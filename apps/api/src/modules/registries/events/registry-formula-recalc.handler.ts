import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  CUSTOM_FIELD_EVENTS,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
  customFieldDefinitionChangedPayloadSchema,
  type CustomFieldValue,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';

import { withSavepoint } from '../../../core/database/savepoint.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsRepository } from '../registry-rows.repository.js';
import { RegistryFormulaRecalcQueue } from './registry-formula-recalc.queue.js';

/** Размер партии строк реестра на одну транзакцию фонового пересчёта (BIZ-08). */
const RECALC_BATCH_SIZE = 100;

/**
 * Вычисляет и материализует формулы привязки (`field_bindings.default_formula`)
 * одной строки реестра в `registry_rows.custom_fields` внутри SAVEPOINT (BIZ-08).
 * Возвращает обновлённый объект `customFields` и список изменённых `fieldId`.
 */
export async function materializeRegistryRowBindings(
  tx: TransactionClient,
  rows: RegistryRowsRepository,
  formulaCells: FormulaCells | undefined,
  registryId: string,
  rowId: string,
  currentFields: Record<string, CustomFieldValue>,
): Promise<{ customFields: Record<string, CustomFieldValue>; changedFields: string[] }> {
  if (!formulaCells?.computeBindingValues) {
    return { customFields: currentFields, changedFields: [] };
  }
  const computed = await formulaCells.computeBindingValues(tx, 'registry_row', rowId, {
    placeId: registryId,
  });
  if (computed.changedFields.length === 0) {
    return { customFields: currentFields, changedFields: [] };
  }
  const nextFields: Record<string, CustomFieldValue> = { ...currentFields };
  for (const fieldId of computed.changedFields) {
    const val = computed.values[fieldId];
    if (val !== null && val !== undefined) nextFields[fieldId] = val;
    else delete nextFields[fieldId];
  }
  await withSavepoint(tx, `rf_${rowId.slice(0, 8)}`, () =>
    rows.updateCustomFields(rowId, nextFields as Prisma.InputJsonValue, tx),
  );
  return { customFields: nextFields, changedFields: computed.changedFields };
}

/**
 * Фоновая материализация формул колонок реестров (`field_bindings.default_formula`, BIZ-08)
 * и сброс TTL-кэша видимости строк (`PERF-03`):
 * - при смене формулы колонки, переменной компании, привязок или удалении атрибута —
 *   пересчитывает затронутые реестры партиями по 100 строк с `FOR UPDATE` и `SAVEPOINT`;
 * - при изменении строк другого реестра / проекта / папки / задачи / письма —
 *   пересчитывает только те реестры, у чьих формул есть зависимость от этого источника.
 */
@Injectable()
export class RegistryFormulaRecalcHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventTypes = [
    CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
    REGISTRY_EVENTS.ROW_CREATED,
    REGISTRY_EVENTS.ROW_UPDATED,
    REGISTRY_EVENTS.ROW_DELETED,
    PROJECT_EVENTS.UPDATED,
    PROJECT_EVENTS.NODE_UPDATED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.STAGE_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
  ] as const;

  private readonly log = new Logger(RegistryFormulaRecalcHandler.name);

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly rows: RegistryRowsRepository,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    @Optional() private readonly access?: RegistryAccessService,
    @Optional() private readonly queue?: RegistryFormulaRecalcQueue,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (
      event.type === REGISTRY_EVENTS.ROW_CREATED ||
      event.type === REGISTRY_EVENTS.ROW_UPDATED ||
      event.type === REGISTRY_EVENTS.ROW_DELETED
    ) {
      const registryId =
        typeof event.payload.registryId === 'string' ? event.payload.registryId : undefined;
      this.access?.invalidateCache(registryId);
      if (!registryId) return;
      if (this.queue?.isReady()) {
        await this.queue.enqueue(event);
        return;
      }
      await this.recalcByRegistrySource(registryId);
      return;
    }

    if (event.type === CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED) {
      if (this.queue?.isReady()) {
        await this.queue.enqueue(event);
        return;
      }
      await this.handleDefinitionChanged(event.payload);
      return;
    }

    // При изменении контекстов сразу сбрасываем кэш видимости (PERF-03) и синхронизируем
    // project_id/node_id (BIZ-09), а тяжёлый пересчёт формул уводим в BullMQ (#1431).
    this.access?.invalidateCache();
    await this.syncMovedContexts(event.type, event.payload);
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.handleContextSourceChanged(event.type, event.payload);
  }

  /** Выполняет тяжёлый пересчёт формул реестров по событию (вызывается воркером BullMQ). */
  async processRecalc(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (
      event.type === REGISTRY_EVENTS.ROW_CREATED ||
      event.type === REGISTRY_EVENTS.ROW_UPDATED ||
      event.type === REGISTRY_EVENTS.ROW_DELETED
    ) {
      const registryId =
        typeof event.payload.registryId === 'string' ? event.payload.registryId : undefined;
      if (registryId) await this.recalcByRegistrySource(registryId);
      return;
    }
    if (event.type === CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED) {
      await this.handleDefinitionChanged(event.payload);
      return;
    }
    await this.handleContextSourceChanged(event.type, event.payload);
  }

  /** Синхронизирует `project_id`/`node_id` строк реестра при переносе задачи или письма (BIZ-09). */
  private async syncMovedContexts(eventType: string, payload: Record<string, unknown>) {
    if (typeof this.rows.syncContextByHost !== 'function') return;
    if (eventType === TASK_EVENTS.UPDATED && typeof payload.taskId === 'string') {
      const projectMoved =
        'projectId' in payload &&
        'previousProjectId' in payload &&
        payload.projectId !== payload.previousProjectId;
      const nodeMoved =
        'nodeId' in payload &&
        'previousNodeId' in payload &&
        payload.nodeId !== payload.previousNodeId;
      if (!projectMoved && !nodeMoved) return;
      const patch: { projectId?: string | null; nodeId?: string | null } = {};
      if (projectMoved)
        patch.projectId = typeof payload.projectId === 'string' ? payload.projectId : null;
      if (nodeMoved) patch.nodeId = typeof payload.nodeId === 'string' ? payload.nodeId : null;
      await this.txRunner.run((tx) =>
        this.rows.syncContextByHost({ taskId: payload.taskId as string }, patch, tx),
      );
      return;
    }
    if (
      eventType === CORRESPONDENCE_EVENTS.LETTER_UPDATED &&
      typeof payload.letterId === 'string'
    ) {
      const changes = Array.isArray(payload.changes)
        ? (payload.changes as { field?: unknown; to?: unknown }[])
        : [];
      const projectChange = changes.find((c) => c.field === 'projectId');
      if (!projectChange) return;
      const nextProjectId = typeof projectChange.to === 'string' ? projectChange.to : null;
      await this.txRunner.run((tx) =>
        this.rows.syncContextByHost(
          { letterId: payload.letterId as string },
          { projectId: nextProjectId },
          tx,
        ),
      );
    }
  }

  /** Реакция на смену `defaultFormula`, `companyValue`, `bindings` или удаление атрибута. */
  private async handleDefinitionChanged(rawPayload: Record<string, unknown>): Promise<void> {
    if (!this.formulaCells.bindingTargetsForChange) return;
    const parsed = customFieldDefinitionChangedPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const defaultFormulaChanged = payload.fields?.includes('defaultFormula') === true;
    const companyChanged = payload.fields?.includes('companyValue') === true;
    const bindingsChanged = payload.fields?.includes('bindings') === true;
    const deleted = payload.change === 'deleted';
    if (!defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;

    const attrNumber =
      companyChanged || deleted
        ? (payload.number ?? (await this.formulaCells.numberByDefinitionId(payload.definitionId)))
        : null;

    const targets = await this.formulaCells.bindingTargetsForChange({
      targetKind: 'registry_kind',
      ...(defaultFormulaChanged || bindingsChanged ? { definitionId: payload.definitionId } : {}),
      ...(attrNumber !== null ? { attrNumber } : {}),
    });
    for (const target of targets) {
      await this.recalcRegistryRows(target.targetId, {});
    }
  }

  /** Пересчитывает реестры, у которых есть ВПР (`registry_lookup`) в изменившийся реестр. */
  private async recalcByRegistrySource(sourceRegistryId: string): Promise<void> {
    if (!this.formulaCells.bindingTargetsForChange) return;
    const targets = await this.formulaCells.bindingTargetsForChange({
      targetKind: 'registry_kind',
      registryId: sourceRegistryId,
    });
    for (const target of targets) {
      await this.recalcRegistryRows(target.targetId, {});
    }
  }

  /** Пересчитывает строки реестров в рамках изменённого проекта, папки, задачи или письма. */
  private async handleContextSourceChanged(
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.formulaCells.bindingTargetsForChange) return;
    const scope = contextScopeOf(eventType, payload);
    if (!scope) return;
    const targets = await this.formulaCells.bindingTargetsForChange({
      targetKind: 'registry_kind',
      sourceKind: scope.sourceKind,
    });
    for (const target of targets) {
      await this.recalcRegistryRows(target.targetId, scope.filter);
    }
    // Пересчёт `ref`-формул строк реестра, ссылающихся на изменившуюся задачу/письмо/папку через JSONB-поле (#557).
    if (scope.refId && typeof this.rows.findIdsReferencingValue === 'function') {
      const refTargets = await this.formulaCells.bindingTargetsForChange({
        targetKind: 'registry_kind',
        sourceKind: 'ref',
      });
      for (const target of refTargets) {
        const ids = await this.rows.findIdsReferencingValue(target.targetId, scope.refId);
        if (ids.length > 0) await this.recalcRowBatch(target.targetId, ids);
      }
    }
  }

  /** Обходит строки реестра keyset-партиями по 100 и материализует изменившиеся формулы. */
  private async recalcRegistryRows(
    registryId: string,
    filter: { projectId?: string; nodeId?: string; taskId?: string; letterId?: string },
  ): Promise<void> {
    let after: { createdAt: Date; id: string } | undefined;
    while (true) {
      const batch = await this.rows.findActiveInScope({
        registryId,
        ...filter,
        limit: RECALC_BATCH_SIZE,
        orderDir: 'asc',
        after,
      });
      if (batch.length === 0) break;
      await this.recalcRowBatch(
        registryId,
        batch.map((r) => r.id),
      );
      if (batch.length < RECALC_BATCH_SIZE) break;
      const last = batch[batch.length - 1]!;
      after = { createdAt: last.createdAt, id: last.id };
    }
  }

  /** Материализует формулы пачки строк `rowIds` внутри транзакции с `FOR UPDATE`. */
  private async recalcRowBatch(registryId: string, rowIds: readonly string[]): Promise<void> {
    await this.txRunner.run(async (tx) => {
      for (const rowId of rowIds) {
        try {
          if (typeof this.rows.lockForUpdate === 'function') {
            if (!(await this.rows.lockForUpdate(tx, registryId, rowId))) continue;
          }
          const fresh = await this.rows.findById(registryId, rowId, tx);
          if (!fresh) continue;
          await materializeRegistryRowBindings(
            tx,
            this.rows,
            this.formulaCells,
            registryId,
            fresh.id,
            (fresh.customFields ?? {}) as Record<string, CustomFieldValue>,
          );
        } catch (error) {
          this.log.warn(
            `Формула строки реестра ${registryId}/${rowId} не пересчитана: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    });
  }
}

/** Определяет вид источника, SQL-рамку и `refId` строк реестра по событию контекста. */
function contextScopeOf(
  eventType: string,
  payload: Record<string, unknown>,
): {
  sourceKind: 'project' | 'folder' | 'parent' | 'ref';
  filter: { projectId?: string; nodeId?: string; taskId?: string; letterId?: string };
  refId?: string;
} | null {
  if (eventType === PROJECT_EVENTS.UPDATED && typeof payload.projectId === 'string') {
    return {
      sourceKind: 'project',
      filter: { projectId: payload.projectId },
      refId: payload.projectId,
    };
  }
  if (eventType === PROJECT_EVENTS.NODE_UPDATED && typeof payload.nodeId === 'string') {
    return { sourceKind: 'folder', filter: { nodeId: payload.nodeId }, refId: payload.nodeId };
  }
  if (
    (eventType === TASK_EVENTS.UPDATED || eventType === TASK_EVENTS.STAGE_CHANGED) &&
    typeof payload.taskId === 'string'
  ) {
    return { sourceKind: 'parent', filter: { taskId: payload.taskId }, refId: payload.taskId };
  }
  if (eventType === CORRESPONDENCE_EVENTS.LETTER_UPDATED && typeof payload.letterId === 'string') {
    return { sourceKind: 'ref', filter: { letterId: payload.letterId }, refId: payload.letterId };
  }
  return null;
}
