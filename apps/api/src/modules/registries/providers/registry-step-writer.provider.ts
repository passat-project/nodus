import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { ErrorCode, REGISTRY_EVENTS, type CustomFieldValue } from '@nodus/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  NUMBER_ISSUE,
  numberingFailureException,
  type NumberIssue,
} from '../../custom-fields/ports/number-issue.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import type {
  RegistryStepWriter,
  StepRegistryRowContext,
  StepRegistryRowLookup,
  StepRegistryRowResult,
} from '../ports/registry-step-writer.port.js';
import { RegistriesRepository, type RegistryRecord } from '../registries.repository.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { registryRowEventRouting } from '../registry-event-routing.js';
import { materializeRegistryRowBindings } from '../events/registry-formula-recalc.handler.js';
import {
  assertRequiredFormSlots,
  buildRegistryRowNumberTarget,
  stripReadOnlyOnCreate,
} from '../registry-row.helpers.js';
import { computeRegistryRowDisplayTitle } from '../registry-rows-hydrator.js';
import { RegistryRowsRepository } from '../registry-rows.repository.js';
import { findStepTargetRows } from './registry-step-lookup.js';

/**
 * Реализация порта записи и удаления строк реестров из шагов процессов (#634/#636):
 * - выполняется от имени системы в транзакции нажатия кнопки/правила;
 * - ставит контекст (`projectId`, `nodeId`, `taskId`/`letterId`, `actorId`, `via`);
 * - поддерживает поиск по ссылке из поля записи (`ref_field`) или keyset-обход по рамке + `where`;
 * - держит границы проекта (чужой проект не затрагивается) и видимость чужой задачи/письма, а также потолок `STEP_LIMITS.records`.
 */
@Injectable()
export class RegistryStepWriterProvider implements RegistryStepWriter {
  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rows: RegistryRowsRepository,
    private readonly eventBus: EventBus,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
    @Inject(forwardRef(() => NUMBER_ISSUE))
    private readonly numbering: NumberIssue,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Optional()
    @Inject(forwardRef(() => FORMULA_CELLS))
    private readonly formulaCells?: FormulaCells,
    @Optional() private readonly access?: RegistryAccessService,
  ) {}

  async addRowFromStep(
    tx: TransactionClient,
    params: {
      registryId: string;
      values: Record<string, CustomFieldValue>;
      context: StepRegistryRowContext;
      trustedFieldIds?: readonly string[];
    },
  ): Promise<StepRegistryRowResult> {
    const registry = await this.requireActiveRegistry(params.registryId, tx);
    const defs = await this.cfRegistry.definitions(
      { target: { kind: 'registry_kind', id: registry.id } },
      tx,
    );
    const sanitizedValues = stripReadOnlyOnCreate(defs, params.values, registry.id);
    const stepActor = {
      id: params.context.actorId,
      permissions: params.context.actorPermissions ?? [],
    };
    const trustedFieldIds =
      params.trustedFieldIds && params.trustedFieldIds.length > 0
        ? new Set(params.trustedFieldIds)
        : undefined;
    const prepared = await this.cfRegistry.prepareCreate(
      {
        target: { kind: 'registry_kind', id: registry.id },
        input: sanitizedValues,
        authorId: params.context.actorId,
        actor: stepActor,
        ...(trustedFieldIds ? { trustedFieldIds } : {}),
      },
      tx,
    );
    // BIZ-12.3: проверяем обязательные слоты формы строки так же строго, как при ручном CRUD.
    assertRequiredFormSlots(registry, defs, prepared);

    const target = await buildRegistryRowNumberTarget(
      this.projects,
      registry.id,
      params.context.projectId,
      params.context.nodeId,
      params.context.taskId,
      prepared,
      tx,
    );
    const plan = await this.numbering.planOnCreate(tx, target, {
      source: 'create',
      values: prepared,
      confirmEmpty: true,
      actorId: params.context.actorId,
    });
    if (!plan.ok) throw numberingFailureException(plan.failure);

    const rowId = randomUUID();
    const issued = await plan.issue(tx, rowId);
    const finalFields = { ...prepared, ...issued };

    const created = await this.rows.create(
      {
        id: rowId,
        registryId: registry.id,
        projectId: params.context.projectId,
        nodeId: params.context.nodeId,
        taskId: params.context.taskId,
        letterId: params.context.letterId,
        customFields: finalFields as Prisma.InputJsonValue,
        createdBy: params.context.actorId,
      },
      tx,
    );
    // BIZ-08: материализуем формулы привязки для строки, созданной шагом процесса.
    const { customFields: materializedFields } = await materializeRegistryRowBindings(
      tx,
      this.rows,
      this.formulaCells,
      registry.id,
      created.id,
      finalFields,
    );

    await this.eventBus.emit(
      tx,
      REGISTRY_EVENTS.ROW_CREATED,
      {
        registryId: registry.id,
        rowId: created.id,
        projectId: created.projectId,
        nodeId: created.nodeId,
        taskId: created.taskId,
        letterId: created.letterId,
        via: params.context.via,
        ...registryRowEventRouting(registry.accessJson, created, params.context.actorId),
      },
      {
        actorId: params.context.actorId,
        aggregateType: 'registry_row',
        aggregateId: created.id,
      },
    );

    return {
      id: created.id,
      title: computeRegistryRowDisplayTitle(registry, materializedFields, defs, created.id),
    };
  }

  async updateMatchingRowsFromStep(
    tx: TransactionClient,
    params: StepRegistryRowLookup & {
      values: Record<string, CustomFieldValue | null>;
      trustedFieldIds?: readonly string[];
    },
  ): Promise<StepRegistryRowResult[]> {
    const registry = await this.requireActiveRegistry(params.registryId, tx);
    const targets = await findStepTargetRows(this.rows, tx, registry, params, this.access);
    if (targets.length === 0) return [];

    const defs = await this.cfRegistry.definitions(
      { target: { kind: 'registry_kind', id: registry.id } },
      tx,
    );
    const stepActor = {
      id: params.context.actorId,
      permissions: params.context.actorPermissions ?? [],
    };
    const trustedFieldIds =
      params.trustedFieldIds && params.trustedFieldIds.length > 0
        ? new Set(params.trustedFieldIds)
        : undefined;
    const patchKeys = Object.keys(params.values);
    // Колонка с формулой привязки на уровне реестра не пишется шагом (решение #660).
    const boundFormulaIds = new Set(
      defs.filter((d) => Boolean(d.bindingFormulas?.[registry.id])).map((d) => d.id),
    );
    const lockedBound = patchKeys.filter((k) => boundFormulaIds.has(k));
    if (lockedBound.length > 0) {
      throw new DomainException(
        ErrorCode.FORMULA_CELL_LOCKED,
        'Formula cell cannot be overwritten by workflow step',
        { fieldIds: lockedBound },
        422,
      );
    }
    const results: StepRegistryRowResult[] = [];
    // DATA-03: блокируем все целевые строки в стабильном порядке `FOR UPDATE` и
    // перечитываем свежий JSONB, чтобы шаг автоматизации не затирал параллельные правки.
    let freshTargets = targets;
    if (typeof this.rows.lockManyForUpdate === 'function') {
      const lockedIds = await this.rows.lockManyForUpdate(
        tx,
        targets.map((row) => row.id),
      );
      if (lockedIds.length === 0) return [];
      const freshRows = await this.rows.findManyByIds(lockedIds, tx);
      const byId = new Map(freshRows.map((row) => [row.id, row]));
      freshTargets = lockedIds
        .map((id) => byId.get(id))
        .filter((row): row is (typeof targets)[number] => Boolean(row));
    }

    for (const row of freshTargets) {
      if (this.formulaCells && patchKeys.length > 0) {
        const locked = await this.formulaCells.lockedFieldIds(
          tx,
          'registry_row',
          row.id,
          patchKeys,
        );
        if (locked.size > 0) {
          throw new DomainException(
            ErrorCode.FORMULA_CELL_LOCKED,
            'Formula cell cannot be overwritten by workflow step',
            { fieldIds: [...locked] },
            422,
          );
        }
      }
      const { next, changes } = await this.cfRegistry.prepareUpdate(
        {
          target: { kind: 'registry_kind', id: registry.id },
          current: (row.customFields ?? {}) as Record<string, CustomFieldValue>,
          patch: params.values,
          actor: stepActor,
          ...(trustedFieldIds ? { trustedFieldIds } : {}),
        },
        tx,
      );
      // BIZ-12.3: шаг автоматизации не может очистить обязательное поле формы реестра.
      assertRequiredFormSlots(registry, defs, next);
      await this.rows.updateCustomFields(row.id, next as Prisma.InputJsonValue, tx);
      // BIZ-08: пересчитываем и материализуем формулы привязки после обновления шагом.
      const materialized = await materializeRegistryRowBindings(
        tx,
        this.rows,
        this.formulaCells,
        registry.id,
        row.id,
        next,
      );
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
          rowId: row.id,
          projectId: row.projectId,
          nodeId: row.nodeId,
          taskId: row.taskId,
          letterId: row.letterId,
          fields: changedKeys,
          via: params.context.via,
          ...registryRowEventRouting(registry.accessJson, row, params.context.actorId),
        },
        { actorId: params.context.actorId, aggregateType: 'registry_row', aggregateId: row.id },
      );
      results.push({
        id: row.id,
        title: computeRegistryRowDisplayTitle(registry, materialized.customFields, defs, row.id),
      });
    }
    return results;
  }

  async deleteMatchingRowsFromStep(
    tx: TransactionClient,
    params: StepRegistryRowLookup,
  ): Promise<StepRegistryRowResult[]> {
    const registry = await this.requireActiveRegistry(params.registryId, tx);
    const targets = await findStepTargetRows(this.rows, tx, registry, params, this.access);
    if (targets.length === 0) return [];

    const defs = await this.cfRegistry.definitions(
      { target: { kind: 'registry_kind', id: registry.id } },
      tx,
    );
    const results: StepRegistryRowResult[] = [];
    // DATA-03: блокируем все целевые строки в стабильном порядке `FOR UPDATE` и
    // перечитываем свежий JSONB, чтобы шаг автоматизации не затирал параллельные правки.
    let freshTargets = targets;
    if (typeof this.rows.lockManyForUpdate === 'function') {
      const lockedIds = await this.rows.lockManyForUpdate(
        tx,
        targets.map((row) => row.id),
      );
      if (lockedIds.length === 0) return [];
      const freshRows = await this.rows.findManyByIds(lockedIds, tx);
      const byId = new Map(freshRows.map((row) => [row.id, row]));
      freshTargets = lockedIds
        .map((id) => byId.get(id))
        .filter((row): row is (typeof targets)[number] => Boolean(row));
    }

    for (const row of freshTargets) {
      const cf = (row.customFields ?? {}) as Record<string, CustomFieldValue>;
      if (this.formulaCells) await this.formulaCells.cleanupHost(tx, 'registry_row', row.id);
      await this.rows.deleteById(row.id, tx);
      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.ROW_DELETED,
        {
          registryId: registry.id,
          rowId: row.id,
          projectId: row.projectId,
          nodeId: row.nodeId,
          taskId: row.taskId,
          letterId: row.letterId,
          via: params.context.via,
          ...registryRowEventRouting(registry.accessJson, row, params.context.actorId),
        },
        { actorId: params.context.actorId, aggregateType: 'registry_row', aggregateId: row.id },
      );
      results.push({
        id: row.id,
        title: computeRegistryRowDisplayTitle(registry, cf, defs, row.id),
      });
    }
    return results;
  }

  /** Проверяет, что целевой реестр существует и не архивирован. */
  private async requireActiveRegistry(
    registryId: string,
    tx: TransactionClient,
  ): Promise<RegistryRecord> {
    const registry = await this.registries.findById(registryId, tx);
    if (!registry) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    if (registry.archivedAt) {
      throw new DomainException(
        ErrorCode.REGISTRY_ARCHIVED,
        'Registry is archived',
        undefined,
        409,
      );
    }
    return registry;
  }
}
