import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  REGISTRY_EVENTS,
  type AnnulRegistryRowBody,
  type AuthUser,
  type CreateRegistryRowBody,
  type CustomFieldValue,
  type RegistryRow,
  type UpdateRegistryRowBody,
} from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../correspondence/ports/letter-ref-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import {
  NUMBER_ISSUE,
  numberingFailureException,
  type NumberIssue,
} from '../custom-fields/ports/number-issue.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../projects/ports/node-ref-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import { RegistryAccessService } from './registry-access.service.js';
import {
  assertRegistryRowActionAllowed,
  emitRegistryRowEvent,
  registryRowNotFound,
} from './registry-event-routing.js';
import { materializeRegistryRowBindings } from './events/registry-formula-recalc.handler.js';
import {
  assertRequiredFormSlots,
  buildRegistryRowNumberTarget,
  resolveRowCreateContext,
  stripReadOnlyOnCreate,
} from './registry-row.helpers.js';
import { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import {
  assertRegistryAllowsDelete,
  assertRegistryPatchMutable,
  assertRegistryRowNotAnnulled,
  lockVisibleRegistryRow,
} from './registry-rows-guards.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';
import { RegistryRowsRepository } from './registry-rows.repository.js';

/**
 * Сервис строк реестра (#636):
 * - чтения делегируются `RegistryRowsQueryService` (I5);
 * - мутации: ручное добавление с выдачей счётчика (#630) и проверкой формы,
 *   правка колонок и удаление строки с проверкой прав реестра и контекстной видимости.
 */
@Injectable()
export class RegistryRowsService {
  constructor(
    private readonly query: RegistryRowsQueryService,
    private readonly rows: RegistryRowsRepository,
    private readonly access: RegistryAccessService,
    private readonly hydrator: RegistryRowsHydrator,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly cfRegistry: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    @Inject(NUMBER_ISSUE) private readonly numbering: NumberIssue,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Optional() @Inject(NODE_REF_READER) private readonly nodes?: NodeRefReader,
    @Optional() @Inject(LETTER_REF_READER) private readonly letters?: LetterRefReader,
  ) {}

  /** Ручное добавление строки реестра с проверкой прав, формы, контекста и выдачей номера. */
  async create(
    user: AuthUser,
    registryId: string,
    body: CreateRegistryRowBody,
  ): Promise<RegistryRow> {
    const { registry } = await this.query.requireRegistryAccess(user, registryId, 'create');
    if (registry.archivedAt) {
      throw new DomainException(
        ErrorCode.REGISTRY_ARCHIVED,
        'Registry is archived',
        undefined,
        409,
      );
    }

    const { projectId, nodeId, taskId, letterId } = await resolveRowCreateContext(user, body, {
      projects: this.projects,
      tasks: this.tasks,
      nodes: this.nodes,
      letters: this.letters,
    });

    const defs = await this.cfRegistry.definitions({
      target: { kind: 'registry_kind', id: registry.id },
    });
    const sanitizedInput = stripReadOnlyOnCreate(defs, body.customFields ?? {}, registry.id);

    return this.txRunner.run(async (tx) => {
      const prepared = await this.cfRegistry.prepareCreate(
        {
          target: { kind: 'registry_kind', id: registry.id },
          input: sanitizedInput,
          authorId: user.id,
          actor: user,
        },
        tx,
      );

      assertRequiredFormSlots(registry, defs, prepared);

      const target = await buildRegistryRowNumberTarget(
        this.projects,
        registry.id,
        projectId,
        nodeId,
        taskId,
        prepared,
        tx,
      );
      const plan = await this.numbering.planOnCreate(tx, target, {
        source: 'create',
        values: prepared,
        confirmEmpty: body.confirmEmptyNumberParts,
        actorId: user.id,
      });
      if (!plan.ok) throw numberingFailureException(plan.failure);

      const rowId = randomUUID();
      const issued = await plan.issue(tx, rowId);
      const finalFields = { ...prepared, ...issued };

      let created = await this.rows.create(
        {
          id: rowId,
          registryId: registry.id,
          projectId,
          nodeId,
          taskId,
          letterId,
          customFields: finalFields as Prisma.InputJsonValue,
          createdBy: user.id,
        },
        tx,
      );

      // BIZ-08: материализуем формулы привязки в JSONB сразу при создании строки.
      const materialized = await materializeRegistryRowBindings(
        tx,
        this.rows,
        this.formulaCells,
        registry.id,
        created.id,
        finalFields,
      );
      if (materialized.changedFields.length > 0) {
        created = { ...created, customFields: materialized.customFields as Prisma.JsonValue };
      }

      await emitRegistryRowEvent(
        this.eventBus,
        tx,
        REGISTRY_EVENTS.ROW_CREATED,
        registry,
        created,
        user.id,
      );

      const [dto] = await this.hydrator.hydrateMany(user, registry, [created], defs, tx);
      return dto!;
    });
  }

  /** Правка колонок строки реестра (счётчики и формульные ячейки защищены сервером). */
  async update(
    user: AuthUser,
    registryId: string,
    rowId: string,
    body: UpdateRegistryRowBody,
  ): Promise<RegistryRow> {
    const { registry, viewer } = await this.query.requireRegistryAccess(user, registryId, 'view');
    assertRegistryRowActionAllowed(registry, viewer.canEdit, 'No edit access to registry');

    const defs = await this.cfRegistry.definitions({
      target: { kind: 'registry_kind', id: registry.id },
    });
    assertRegistryPatchMutable(registry.id, defs, Object.keys(body.customFields));

    return this.txRunner.run(async (tx) => {
      // DATA-03: блокируем строку реестра `FOR UPDATE` до чтения JSONB.
      const current = await lockVisibleRegistryRow(
        this.rows,
        this.access,
        tx,
        registry,
        rowId,
        user,
      );
      assertRegistryRowNotAnnulled(current, 'Annulled registry row cannot be edited');

      const locked = await this.formulaCells.lockedFieldIds(
        tx,
        'registry_row',
        rowId,
        Object.keys(body.customFields),
      );
      if (locked.size > 0) {
        throw new DomainException(
          ErrorCode.FORMULA_CELL_LOCKED,
          'Formula cell cannot be edited manually',
          { fieldIds: [...locked] },
          422,
        );
      }

      const { next, changes } = await this.cfRegistry.prepareUpdate(
        {
          target: { kind: 'registry_kind', id: registry.id },
          current: (current.customFields ?? {}) as Record<string, CustomFieldValue>,
          patch: body.customFields,
          actor: user,
        },
        tx,
      );

      assertRequiredFormSlots(registry, defs, next);

      let updated: Awaited<ReturnType<typeof this.rows.updateCustomFields>>;
      try {
        updated = await this.rows.updateCustomFields(rowId, next as Prisma.InputJsonValue, tx);
      } catch (error) {
        // Конкурентное удаление строки (P2025) → штатный 404 вместо 500 (DATA-03).
        if ((error as { code?: string }).code === 'P2025') throw registryRowNotFound();
        throw error;
      }
      // BIZ-08: синхронная материализация формул привязки после правки колонок.
      const materialized = await materializeRegistryRowBindings(
        tx,
        this.rows,
        this.formulaCells,
        registry.id,
        updated.id,
        next,
      );
      if (materialized.changedFields.length > 0) {
        updated = { ...updated, customFields: materialized.customFields as Prisma.JsonValue };
      }
      const changedKeys = [
        ...new Set([
          ...changes.map((c) => `cf.${c.fieldId}`),
          ...materialized.changedFields.map((fid) => `cf.${fid}`),
        ]),
      ];
      await emitRegistryRowEvent(
        this.eventBus,
        tx,
        REGISTRY_EVENTS.ROW_UPDATED,
        registry,
        updated,
        user.id,
        { fields: changedKeys },
      );

      const [dto] = await this.hydrator.hydrateMany(user, registry, [updated], defs, tx);
      return dto!;
    });
  }

  /** Удаление строки реестра (запрещено при `appendOnly`; номера счётчиков не освобождаются). */
  async deleteRow(user: AuthUser, registryId: string, rowId: string): Promise<void> {
    const { registry, viewer } = await this.query.requireRegistryAccess(user, registryId, 'view');
    assertRegistryAllowsDelete(registry);
    assertRegistryRowActionAllowed(registry, viewer.canDelete, 'No delete access to registry');

    await this.txRunner.run(async (tx) => {
      const current = await this.rows.findById(registry.id, rowId, tx);
      if (!current || !(await this.access.isRowContextVisible(current, user, { fresh: true }))) {
        throw registryRowNotFound();
      }
      await this.formulaCells.cleanupHost(tx, 'registry_row', rowId);
      await this.rows.deleteById(rowId, tx);
      await emitRegistryRowEvent(
        this.eventBus,
        tx,
        REGISTRY_EVENTS.ROW_DELETED,
        registry,
        current,
        user.id,
      );
    });
  }

  /** Аннулирование строки реестра с обязательной причиной (#557): строка остаётся в журнале. */
  async annulRow(
    user: AuthUser,
    registryId: string,
    rowId: string,
    body: AnnulRegistryRowBody,
  ): Promise<RegistryRow> {
    const { registry, viewer } = await this.query.requireRegistryAccess(user, registryId, 'view');
    assertRegistryRowActionAllowed(
      registry,
      Boolean(viewer.canAnnul),
      'No annul access to registry',
    );
    const defs = await this.cfRegistry.definitions({
      target: { kind: 'registry_kind', id: registry.id },
    });

    return this.txRunner.run(async (tx) => {
      const current = await lockVisibleRegistryRow(
        this.rows,
        this.access,
        tx,
        registry,
        rowId,
        user,
      );
      assertRegistryRowNotAnnulled(current, 'Registry row is already annulled');
      const updated = await this.rows.annul(
        rowId,
        { annulledAt: new Date(), annulledBy: user.id, annulReason: body.reason },
        tx,
      );
      await emitRegistryRowEvent(
        this.eventBus,
        tx,
        REGISTRY_EVENTS.ROW_ANNULLED,
        registry,
        updated,
        user.id,
        { reason: body.reason },
      );
      const [dto] = await this.hydrator.hydrateMany(user, registry, [updated], defs, tx);
      return dto!;
    });
  }
}
