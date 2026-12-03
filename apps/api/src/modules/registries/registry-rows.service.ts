import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  REGISTRY_EVENTS,
  type AuthUser,
  type CreateRegistryRowBody,
  type CustomFieldValue,
  type RegistryRow,
  type UpdateRegistryRowBody,
  type VoidRegistryRowBody,
} from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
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
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import { RegistryAccessService } from './registry-access.service.js';
import {
  assertRequiredFormSlots,
  buildRegistryRowNumberTarget,
  stripReadOnlyOnCreate,
} from './registry-row.helpers.js';
import { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';
import { RegistryRowsRepository } from './registry-rows.repository.js';

/**
 * Сервис строк реестра (#636):
 * - чтения делегируются `RegistryRowsQueryService` (I5);
 * - мутации: ручное добавление с выдачей счётчика (#630) и проверкой формы,
 *   правка (запрещена в `appendOnly` → 409) и аннулирование с причиной.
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

    const projectId = body.projectId ?? null;
    const nodeId = body.nodeId ?? null;
    const taskId = body.taskId ?? null;
    const letterId = body.letterId ?? null;

    if (projectId) await this.projects.assertTaskProjectVisible(user, projectId);
    if (projectId && nodeId) await this.projects.assertNodeAllowed(projectId, nodeId);
    if (taskId) {
      const ok = await this.tasks.visibleFor(taskId, user);
      if (!ok) {
        throw new DomainException(
          ErrorCode.REGISTRY_SCOPE_FORBIDDEN,
          'Task not accessible',
          undefined,
          404,
        );
      }
    }

    const defs = await this.cfRegistry.definitions({
      target: { kind: 'registry_kind', id: registry.id },
    });
    const sanitizedInput = stripReadOnlyOnCreate(defs, body.customFields ?? {});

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

      const created = await this.rows.create(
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

  /** Правка колонок строки (в режиме `appendOnly` запрещена сервером — 409). */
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
    if (registry.appendOnly) {
      throw new DomainException(
        ErrorCode.REGISTRY_APPEND_ONLY,
        'Registry is append-only; rows cannot be edited',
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
    for (const key of Object.keys(body.customFields)) {
      if (counterIds.has(key)) {
        throw new DomainException(
          ErrorCode.NUMBER_CELL_IMMUTABLE,
          'Counter cell is immutable',
          { fieldId: key },
          422,
        );
      }
    }

    return this.txRunner.run(async (tx) => {
      const current = await this.rows.findById(registry.id, rowId, tx);
      if (!current || !(await this.access.isRowContextVisible(current, user, { fresh: true }))) {
        throw new DomainException(
          ErrorCode.REGISTRY_NOT_FOUND,
          'Registry row not found',
          undefined,
          404,
        );
      }
      if (current.voidedAt) {
        throw new DomainException(
          ErrorCode.REGISTRY_ROW_ALREADY_VOIDED,
          'Voided row cannot be edited',
          undefined,
          409,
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

      const updated = await this.rows.updateCustomFields(rowId, next as Prisma.InputJsonValue, tx);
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
          fields: changes.map((c) => `cf.${c.fieldId}`),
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

  /** Аннулирование строки с обязательной причиной (номер не освобождается). */
  async voidRow(
    user: AuthUser,
    registryId: string,
    rowId: string,
    body: VoidRegistryRowBody,
  ): Promise<RegistryRow> {
    const { registry, viewer } = await this.query.requireRegistryAccess(user, registryId, 'view');
    if (!viewer.canVoid) {
      throw DomainException.forbidden('No void access to registry');
    }
    const defs = await this.cfRegistry.definitions({
      target: { kind: 'registry_kind', id: registry.id },
    });
    return this.txRunner.run(async (tx) => {
      const current = await this.rows.findById(registry.id, rowId, tx);
      if (!current || !(await this.access.isRowContextVisible(current, user, { fresh: true }))) {
        throw new DomainException(
          ErrorCode.REGISTRY_NOT_FOUND,
          'Registry row not found',
          undefined,
          404,
        );
      }
      if (current.voidedAt) {
        throw new DomainException(
          ErrorCode.REGISTRY_ROW_ALREADY_VOIDED,
          'Row is already voided',
          undefined,
          409,
        );
      }
      const updated = await this.rows.voidRow(rowId, user.id, body.reason, tx);
      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.ROW_VOIDED,
        {
          registryId: registry.id,
          rowId: updated.id,
          projectId: updated.projectId,
          nodeId: updated.nodeId,
          taskId: updated.taskId,
          letterId: updated.letterId,
          reason: body.reason,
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
}
