import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  REGISTRY_EVENTS,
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
import { registryRowEventRouting } from './registry-event-routing.js';
import { materializeRegistryRowBindings } from './events/registry-formula-recalc.handler.js';
import {
  assertRequiredFormSlots,
  buildRegistryRowNumberTarget,
  resolveRowCreateContext,
  stripReadOnlyOnCreate,
} from './registry-row.helpers.js';
import { RegistryRowsHydrator } from './registry-rows-hydrator.js';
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

      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.ROW_CREATED,
        {
          registryId: registry.id,
          rowId: created.id,
          projectId,
          nodeId,
          taskId,
          letterId,
          ...registryRowEventRouting(registry.accessJson, created, user.id),
        },
        {
          actorId: user.id,
          aggregateType: 'registry_row',
          aggregateId: created.id,
        },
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
    if (registry.archivedAt) {
      throw new DomainException(
        ErrorCode.REGISTRY_ARCHIVED,
        'Registry is archived',
        undefined,
        409,
      );
    }
    if (!viewer.canEdit) {
      throw DomainException.forbidden('No edit access to registry');
    }

    const defs = await this.cfRegistry.definitions({
      target: { kind: 'registry_kind', id: registry.id },
    });
    const counterIds = new Set(defs.filter((d) => d.type === 'counter').map((d) => d.id));
    const boundFormulaIds = new Set(
      defs.filter((d) => Boolean(d.bindingFormulas?.[registry.id])).map((d) => d.id),
    );
    const patchKeys = Object.keys(body.customFields);
    for (const key of patchKeys) {
      if (counterIds.has(key)) {
        throw new DomainException(
          ErrorCode.NUMBER_CELL_IMMUTABLE,
          'Counter cell is immutable',
          { fieldId: key },
          422,
        );
      }
    }
    const lockedBound = patchKeys.filter((k) => boundFormulaIds.has(k));
    if (lockedBound.length > 0) {
      throw new DomainException(
        ErrorCode.FORMULA_CELL_LOCKED,
        'Formula cell cannot be edited manually',
        { fieldIds: lockedBound },
        422,
      );
    }

    return this.txRunner.run(async (tx) => {
      // DATA-03: блокируем строку реестра `FOR UPDATE` до чтения JSONB, чтобы
      // конкурентные правки разных колонок не затирали значения друг друга.
      if (typeof this.rows.lockForUpdate === 'function') {
        const lockedRow = await this.rows.lockForUpdate(tx, registry.id, rowId);
        if (!lockedRow) {
          throw new DomainException(
            ErrorCode.REGISTRY_NOT_FOUND,
            'Registry row not found',
            undefined,
            404,
          );
        }
      }
      const current = await this.rows.findById(registry.id, rowId, tx);
      if (!current || !(await this.access.isRowContextVisible(current, user, { fresh: true }))) {
        throw new DomainException(
          ErrorCode.REGISTRY_NOT_FOUND,
          'Registry row not found',
          undefined,
          404,
        );
      }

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
        if ((error as { code?: string }).code === 'P2025') {
          throw new DomainException(
            ErrorCode.REGISTRY_NOT_FOUND,
            'Registry row not found',
            undefined,
            404,
          );
        }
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
      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.ROW_UPDATED,
        {
          registryId: registry.id,
          rowId: updated.id,
          projectId: updated.projectId,
          nodeId: updated.nodeId,
          taskId: updated.taskId,
          letterId: updated.letterId,
          fields: changedKeys,
          ...registryRowEventRouting(registry.accessJson, updated, user.id),
        },
        {
          actorId: user.id,
          aggregateType: 'registry_row',
          aggregateId: updated.id,
        },
      );

      const [dto] = await this.hydrator.hydrateMany(user, registry, [updated], defs, tx);
      return dto!;
    });
  }

  /** Удаление строки реестра (номер счётчика в `number_assignments` не освобождается). */
  async deleteRow(user: AuthUser, registryId: string, rowId: string): Promise<void> {
    const { registry, viewer } = await this.query.requireRegistryAccess(user, registryId, 'view');
    if (registry.archivedAt) {
      throw new DomainException(
        ErrorCode.REGISTRY_ARCHIVED,
        'Registry is archived',
        undefined,
        409,
      );
    }
    if (!viewer.canDelete) {
      throw DomainException.forbidden('No delete access to registry');
    }

    await this.txRunner.run(async (tx) => {
      const current = await this.rows.findById(registry.id, rowId, tx);
      if (!current || !(await this.access.isRowContextVisible(current, user, { fresh: true }))) {
        throw new DomainException(
          ErrorCode.REGISTRY_NOT_FOUND,
          'Registry row not found',
          undefined,
          404,
        );
      }
      await this.formulaCells.cleanupHost(tx, 'registry_row', rowId);
      await this.rows.deleteById(rowId, tx);
      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.ROW_DELETED,
        {
          registryId: registry.id,
          rowId: current.id,
          projectId: current.projectId,
          nodeId: current.nodeId,
          taskId: current.taskId,
          letterId: current.letterId,
          ...registryRowEventRouting(registry.accessJson, current, user.id),
        },
        { actorId: user.id, aggregateType: 'registry_row', aggregateId: current.id },
      );
    });
  }
}
