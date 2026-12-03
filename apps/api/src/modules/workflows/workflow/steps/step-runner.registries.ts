import {
  ErrorCode,
  customFieldIdOfKey,
  type AutomationVia,
  type CatalogStep,
  type CustomFieldValue,
  type RegistryRowFilter,
  type StepFieldWrite,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { ConditionRuntime } from '../conditions/evaluator.service.js';
import type {
  RegistryStepWriter,
  StepRegistryRowContext,
  StepRegistryRowFilter,
} from '../../../registries/ports/registry-step-writer.port.js';
import type { WorkflowStepTargetRegistry } from './step-target.registry.js';
import type { StepReportEntry, StepRunContext, StepRunner } from './step-runner.service.js';
import { entry, reasonOf } from './step-runner.helpers.js';

/** Собирает контекст записи-хоста и её текущие значения полей для шагов работы с реестрами (#636). */
async function buildRowContext(
  ctx: StepRunContext,
  runtime: ConditionRuntime,
  via: AutomationVia,
): Promise<{
  context: StepRegistryRowContext;
  hostValues: Readonly<Record<string, unknown>>;
}> {
  const hostSelection = await runtime.matching({ subject: { kind: 'self' }, where: [] });
  const hostRecord = hostSelection.records[0];
  const hostKind = ctx.host.kind === 'registry_row' ? 'task' : ctx.host.kind;
  const taskId =
    ctx.host.kind === 'task'
      ? ctx.host.id
      : ctx.host.kind === 'registry_row'
        ? (hostRecord?.taskId ?? hostRecord?.parentId ?? null)
        : null;
  const letterId =
    ctx.host.kind === 'letter'
      ? ctx.host.id
      : ctx.host.kind === 'registry_row'
        ? (hostRecord?.letterId ?? null)
        : null;
  return {
    context: {
      hostKind,
      hostId: ctx.host.id,
      projectId: hostRecord?.projectId ?? null,
      nodeId: ctx.host.kind === 'node' ? ctx.host.id : (hostRecord?.nodeId ?? null),
      taskId,
      letterId,
      actorId: ctx.actor.id,
      actorPermissions: ctx.actor.permissions,
      via,
    },
    hostValues: hostRecord?.values ?? {},
  };
}

/** Собирает UUID атрибутов, вычисленных формулой шага: для них разрешена
 *  системная проверка существования ссылки; статические значения (`kind === 'value'`)
 *  проверяются строго по видимости актора (#636). */
function formulaFieldIds(writes: readonly StepFieldWrite[]): string[] {
  const ids: string[] = [];
  for (const write of writes) {
    if (write.value.kind !== 'formula') continue;
    const id = customFieldIdOfKey(write.field);
    if (id) ids.push(id);
  }
  return ids;
}

/** Вычисляет динамические значения условий поиска строк реестра (константа / формула / кто нажал). */
async function resolveRowFilters(
  runner: StepRunner,
  tx: TransactionClient,
  filters: readonly RegistryRowFilter[],
  path: string,
  kind: string,
  ctx: StepRunContext,
): Promise<StepRegistryRowFilter[]> {
  // Группируем фильтры в батчи с уникальными `field`: два условия на одну колонку
  // (например `>=` и `<=` для диапазона) считаются в разных батчах и не затирают друг друга.
  const batches: Array<Array<{ idx: number; write: StepFieldWrite }>> = [];
  filters.forEach((filter, idx) => {
    if (filter.op === 'filled' || filter.op === 'not_filled' || !filter.value) return;
    let targetBatch = batches.find((b) => b.every((item) => item.write.field !== filter.field));
    if (!targetBatch) {
      targetBatch = [];
      batches.push(targetBatch);
    }
    targetBatch.push({ idx, write: { field: filter.field, value: filter.value } });
  });

  const computedByIdx = new Map<number, CustomFieldValue | null>();
  for (const batch of batches) {
    const computed = await runner.values(
      tx,
      batch.map((b) => b.write),
      path,
      kind,
      ctx,
    );
    for (const item of batch) {
      const fieldId = customFieldIdOfKey(item.write.field);
      if (!fieldId) continue;
      computedByIdx.set(
        item.idx,
        (computed.customFields?.[fieldId] ?? null) as CustomFieldValue | null,
      );
    }
  }

  const resolved: StepRegistryRowFilter[] = [];
  for (const [idx, filter] of filters.entries()) {
    const fieldId = customFieldIdOfKey(filter.field);
    if (!fieldId) continue;
    if (filter.op === 'filled' || filter.op === 'not_filled') {
      resolved.push({ fieldId, op: filter.op });
      continue;
    }
    resolved.push({
      fieldId,
      op: filter.op,
      value: computedByIdx.get(idx) ?? null,
    });
  }
  return resolved;
}

/** Извлекает UUID строки реестра из поля-ссылки текущей записи при `scope === 'ref_field'`. */
function extractRefRowId(
  hostValues: Readonly<Record<string, unknown>>,
  refField: string | null | undefined,
): string | null {
  if (!refField) return null;
  const fieldId = customFieldIdOfKey(refField);
  if (!fieldId) return null;
  const raw = hostValues[fieldId];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** Перехватывает доменную ошибку записи реестра и превращает её в `WORKFLOW_STEP_FAILED`. */
async function guardRegistryWrite<T>(
  runner: StepRunner,
  tx: TransactionClient,
  ctx: StepRunContext,
  path: string,
  kind: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof DomainException) {
      if (error.code === ErrorCode.WORKFLOW_STEP_FAILED) throw error;
      throw await runner.failure(
        tx,
        ctx,
        path,
        kind,
        reasonOf(error, 'field_invalid'),
        null,
        error,
      );
    }
    throw error;
  }
}

/**
 * Шаг «Добавить строку в реестр» (#636):
 * - вычисляет значения полей по записи-хозяину шага;
 * - записывает строку в реестр в той же транзакции, наследуя контекст и выдавая номер счётчика;
 * - при заданном `saveToField` сохраняет ссылку на созданную строку в атрибут текущей записи.
 */
export async function runAddRegistryRowStep(
  runner: StepRunner,
  writer: RegistryStepWriter | undefined,
  targets: WorkflowStepTargetRegistry,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'add_registry_row' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
  via: AutomationVia,
): Promise<StepReportEntry> {
  if (!writer) {
    throw await runner.failure(tx, ctx, path, step.kind, 'record_unsupported', null);
  }
  const computed = await runner.values(tx, step.writes, path, step.kind, ctx);
  const customValues: Record<string, CustomFieldValue> = {};
  for (const [fieldId, value] of Object.entries(computed.customFields ?? {})) {
    if (value !== null && value !== undefined) {
      customValues[fieldId] = value as CustomFieldValue;
    }
  }
  const { context } = await buildRowContext(ctx, runtime, via);
  const trustedFieldIds = formulaFieldIds(step.writes);
  const created = await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
    writer.addRowFromStep(tx, {
      registryId: step.registryId,
      values: customValues,
      context,
      ...(trustedFieldIds.length > 0 ? { trustedFieldIds } : {}),
    }),
  );

  // Сохранение ссылки на созданную строку в атрибут текущей задачи/письма (решение боли ID).
  if (step.saveToField && (ctx.host.kind === 'task' || ctx.host.kind === 'letter')) {
    const saveFieldId = customFieldIdOfKey(step.saveToField);
    const hostTarget = targets.find(ctx.host.kind);
    if (saveFieldId && hostTarget) {
      await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
        hostTarget.writeFields(
          tx,
          ctx.host.id,
          { customFields: { [saveFieldId]: created.id }, trustedFieldIds: [saveFieldId] },
          { actorId: ctx.actor.id },
        ),
      );
    }
  }

  return {
    step: path,
    kind: step.kind,
    skipped: false,
    records: [{ kind: 'registry_row', id: created.id }],
  };
}

/**
 * Шаг «Изменить строку реестра» (#636):
 * находит строки реестра по полю-ссылке записи (`ref_field`) или по рамке
 * (`self` | `folder` | `project` | `all`) и динамическим условиям `where`, затем обновляет колонки.
 */
export async function runUpdateRegistryRowStep(
  runner: StepRunner,
  writer: RegistryStepWriter | undefined,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'update_registry_row' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
  via: AutomationVia,
): Promise<StepReportEntry> {
  if (!writer) {
    throw await runner.failure(tx, ctx, path, step.kind, 'record_unsupported', null);
  }
  const computed = await runner.values(tx, step.writes, path, step.kind, ctx);
  const patchValues: Record<string, CustomFieldValue | null> = {};
  for (const [fieldId, value] of Object.entries(computed.customFields ?? {})) {
    if (value !== undefined) {
      patchValues[fieldId] = value as CustomFieldValue | null;
    }
  }
  const { context, hostValues } = await buildRowContext(ctx, runtime, via);
  const resolvedWhere =
    step.scope === 'ref_field'
      ? []
      : await resolveRowFilters(runner, tx, step.where, path, step.kind, ctx);
  const refRowId = step.scope === 'ref_field' ? extractRefRowId(hostValues, step.refField) : null;
  const trustedFieldIds = formulaFieldIds(step.writes);

  const updated = await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
    writer.updateMatchingRowsFromStep(tx, {
      registryId: step.registryId,
      scope: step.scope,
      refRowId,
      where: resolvedWhere,
      match: step.match,
      values: patchValues,
      context,
      ...(trustedFieldIds.length > 0 ? { trustedFieldIds } : {}),
    }),
  );
  if (updated.length === 0) return entry(path, step.kind, []);
  return {
    step: path,
    kind: step.kind,
    skipped: false,
    records: updated.map((row) => ({ kind: 'registry_row', id: row.id })),
  };
}

/**
 * Шаг «Удалить строку реестра» (#636):
 * находит строки реестра по полю-ссылке записи (`ref_field`) или по рамке и динамическим
 * условиям `where` и удаляет их в транзакции нажатия, эмитя `registry.row_deleted` с `via`.
 */
export async function runDeleteRegistryRowStep(
  runner: StepRunner,
  writer: RegistryStepWriter | undefined,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'delete_registry_row' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
  via: AutomationVia,
): Promise<StepReportEntry> {
  if (!writer) {
    throw await runner.failure(tx, ctx, path, step.kind, 'record_unsupported', null);
  }
  const { context, hostValues } = await buildRowContext(ctx, runtime, via);
  const resolvedWhere =
    step.scope === 'ref_field'
      ? []
      : await resolveRowFilters(runner, tx, step.where, path, step.kind, ctx);
  const refRowId = step.scope === 'ref_field' ? extractRefRowId(hostValues, step.refField) : null;

  const deleted = await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
    writer.deleteMatchingRowsFromStep(tx, {
      registryId: step.registryId,
      scope: step.scope,
      refRowId,
      where: resolvedWhere,
      match: step.match,
      context,
    }),
  );
  if (deleted.length === 0) return entry(path, step.kind, []);
  return {
    step: path,
    kind: step.kind,
    skipped: false,
    records: deleted.map((row) => ({ kind: 'registry_row', id: row.id })),
  };
}
