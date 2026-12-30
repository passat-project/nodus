import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  CUSTOM_FIELD_EVENTS,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  WORKFLOW_EVENTS,
  customFieldDefinitionChangedPayloadSchema,
  type CustomFieldValue,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../../core/database/savepoint.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsRepository } from '../registry-rows.repository.js';
import {
  REGISTRY_FORMULA_RECALC_EVENTS,
  contextScopeOf,
  isTaskVisibilityChanged,
  materializeRegistryRowBindings,
  syncMovedRegistryContexts,
} from './registry-formula-recalc.helpers.js';
import { RegistryFormulaRecalcQueue } from './registry-formula-recalc.queue.js';

export { materializeRegistryRowBindings };

/** Размер партии строк реестра на одну транзакцию фонового пересчёта (укладывается << 10с). */
const RECALC_BATCH_SIZE = 25;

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
  static readonly eventTypes = REGISTRY_FORMULA_RECALC_EVENTS;

  private readonly log = new Logger(RegistryFormulaRecalcHandler.name);

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly rows: RegistryRowsRepository,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    @Optional() private readonly access?: RegistryAccessService,
    @Optional() private readonly queue?: RegistryFormulaRecalcQueue,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (event.type === REGISTRY_EVENTS.UPDATED || event.type === REGISTRY_EVENTS.ARCHIVED) {
      const registryId =
        typeof event.payload.registryId === 'string' ? event.payload.registryId : undefined;
      this.access?.invalidateCache(registryId);
      const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
      const accessChanged =
        event.type === REGISTRY_EVENTS.ARCHIVED ||
        fields.includes('accessJson') ||
        fields.includes('archivedAt');
      if (!registryId || !accessChanged) return;
      if (this.queue?.isReady()) {
        await this.queue.enqueue(event);
        return;
      }
      await this.recalcByRegistrySource(registryId);
      return;
    }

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

    if (event.type === CALENDAR_EVENTS.WORK_CALENDAR_CHANGED) {
      if (this.queue?.isReady()) {
        await this.queue.enqueue(event);
        return;
      }
      await this.recalcWorkCalendarRegistries();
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

    if (event.type === WORKFLOW_EVENTS.TYPE_UPDATED) {
      this.access?.invalidateCache();
      const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
      if (!isTaskVisibilityChanged(fields)) return;
      if (this.queue?.isReady()) {
        await this.queue.enqueue(event);
        return;
      }
      await this.recalcTaskDependentRegistries();
      return;
    }

    // При изменении контекстов/доступа сразу сбрасываем кэш видимости (PERF-03, W10-19)
    // и синхронизируем project_id/node_id (BIZ-09), а тяжёлый пересчёт формул уводим в BullMQ (#1431).
    this.access?.invalidateCache();
    await this.syncMovedContexts(event.type, event.payload);
    if (!contextScopeOf(event.type, event.payload)) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.handleContextSourceChanged(event.type, event.payload);
  }

  /** Выполняет тяжёлый пересчёт формул реестров по событию (вызывается воркером BullMQ). */
  async processRecalc(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (
      event.type === REGISTRY_EVENTS.UPDATED ||
      event.type === REGISTRY_EVENTS.ARCHIVED ||
      event.type === REGISTRY_EVENTS.ROW_CREATED ||
      event.type === REGISTRY_EVENTS.ROW_UPDATED ||
      event.type === REGISTRY_EVENTS.ROW_DELETED
    ) {
      const registryId =
        typeof event.payload.registryId === 'string' ? event.payload.registryId : undefined;
      if (registryId) await this.recalcByRegistrySource(registryId);
      return;
    }
    if (event.type === CALENDAR_EVENTS.WORK_CALENDAR_CHANGED) {
      await this.recalcWorkCalendarRegistries();
      return;
    }
    if (event.type === CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED) {
      await this.handleDefinitionChanged(event.payload);
      return;
    }
    if (event.type === WORKFLOW_EVENTS.TYPE_UPDATED) {
      await this.recalcTaskDependentRegistries();
      return;
    }
    await this.handleContextSourceChanged(event.type, event.payload);
  }

  /** Синхронизирует `project_id`/`node_id` строк реестра при переносе задачи или письма (BIZ-09). */
  private syncMovedContexts(eventType: string, payload: Record<string, unknown>) {
    return syncMovedRegistryContexts(this.txRunner, this.rows, eventType, payload);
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

  /** Пересчитывает реестры с формулами, использующими `ВЫХОДНОЙ(...)` (#2061). */
  private async recalcWorkCalendarRegistries(): Promise<void> {
    if (!this.formulaCells.bindingTargetsForChange) return;
    const targets = await this.formulaCells.bindingTargetsForChange({
      targetKind: 'registry_kind',
      sourceKind: 'work_calendar',
    });
    for (const target of targets) {
      await this.recalcRegistryRows(target.targetId, {});
    }
  }

  /** Пересчитывает реестры с формулами от задач после смены `taskVisibility` типа (W10-02). */
  private async recalcTaskDependentRegistries(): Promise<void> {
    if (!this.formulaCells.bindingTargetsForChange) return;
    const [parentTargets, refTargets] = await Promise.all([
      this.formulaCells.bindingTargetsForChange({
        targetKind: 'registry_kind',
        sourceKind: 'parent',
      }),
      this.formulaCells.bindingTargetsForChange({ targetKind: 'registry_kind', sourceKind: 'ref' }),
    ]);
    const uniqueIds = [...new Set([...parentTargets, ...refTargets].map((t) => t.targetId))];
    for (const targetId of uniqueIds) {
      await this.recalcRegistryRows(targetId, {});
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
    const visibilityVprTargets =
      eventType === PROJECT_EVENTS.UPDATED &&
      Array.isArray(payload.fields) &&
      payload.fields.includes('visibility')
        ? await this.formulaCells.bindingTargetsForChange({
            targetKind: 'registry_kind',
            sourceKind: 'registry_lookup',
          })
        : [];
    const targetIds = [...new Set([...targets, ...visibilityVprTargets].map((t) => t.targetId))];
    for (const targetId of targetIds) {
      await this.recalcRegistryRows(targetId, scope.filter);
    }
    // Пересчёт `ref`-формул строк реестра keyset-чанками по 100 без обрезки LIMIT 500 (W10-01).
    if (scope.refId && typeof this.rows.findIdsReferencingValue === 'function') {
      const refTargets = await this.formulaCells.bindingTargetsForChange({
        targetKind: 'registry_kind',
        sourceKind: 'ref',
      });
      for (const target of refTargets) {
        let afterId: string | undefined;
        while (true) {
          const ids = await this.rows.findIdsReferencingValue(
            target.targetId,
            scope.refId,
            undefined,
            {
              afterId,
              limit: RECALC_BATCH_SIZE,
            },
          );
          if (ids.length === 0) break;
          await this.recalcRowBatch(target.targetId, ids);
          if (ids.length < RECALC_BATCH_SIZE) break;
          afterId = ids[ids.length - 1];
        }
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

  /**
   * Материализует формулы пачки строк `rowIds` в отсортированном порядке (`id ASC`, W10-13),
   * изолируя каждую итерацию целиком в SAVEPOINT (W10-01). Транзиентные ошибки PG
   * (`40P01`/`55P03`) пробрасываются наверх для ретрая BullMQ.
   */
  private async recalcRowBatch(registryId: string, rowIds: readonly string[]): Promise<void> {
    const sortedIds = [...new Set(rowIds)].sort();
    for (let offset = 0; offset < sortedIds.length; offset += RECALC_BATCH_SIZE) {
      const chunk = sortedIds.slice(offset, offset + RECALC_BATCH_SIZE);
      await this.txRunner.run(async (tx) => {
        for (const rowId of chunk) {
          try {
            await withSavepoint(tx, `rr_${rowId.slice(0, 8)}`, async () => {
              if (typeof this.rows.lockForUpdate === 'function') {
                if (!(await this.rows.lockForUpdate(tx, registryId, rowId))) return;
              }
              const fresh = await this.rows.findById(registryId, rowId, tx);
              if (!fresh) return;
              await materializeRegistryRowBindings(
                tx,
                this.rows,
                this.formulaCells,
                registryId,
                fresh.id,
                (fresh.customFields ?? {}) as Record<string, CustomFieldValue>,
                { skipSavepoint: true },
              );
            });
          } catch (error) {
            if (isTransientPgError(error)) throw error;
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
}
