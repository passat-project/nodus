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
  StepRegistryRowContext,
  StepRegistryRowFilter,
} from '../../../registries/ports/registry-step-writer.port.js';
import type { StepRunContext, StepRunner } from './step-runner.service.js';
import { reasonOf } from './step-runner.helpers.js';

/** Собирает контекст записи-хоста и её текущие значения полей для шагов работы с реестрами (#636). */
export async function buildRowContext(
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
        : (ctx.state?.lastCreatedTask?.id ?? null);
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

/** Собирает UUID атрибутов, для которых ПОСЛЕДНЯЯ запись в `writes` задана системно-гарантированным
 *  источником шага (`self_ref`, `previous_step_record`). Произвольные формулы и последующая перезапись
 *  поля недоверенным значением намеренно снимают доверие, чтобы не обходить проверку видимости ссылок. */
export function formulaFieldIds(writes: readonly StepFieldWrite[]): string[] {
  const trustedByField = new Map<string, boolean>();
  for (const write of writes) {
    const id = customFieldIdOfKey(write.field);
    if (!id) continue;
    const trusted = write.value.kind === 'self_ref' || write.value.kind === 'previous_step_record';
    trustedByField.set(id, trusted);
  }
  const ids: string[] = [];
  for (const [id, trusted] of trustedByField) {
    if (trusted) ids.push(id);
  }
  return ids;
}

/** Вычисляет динамические значения условий поиска строк реестра (константа / формула / кто нажал). */
export async function resolveRowFilters(
  runner: StepRunner,
  tx: TransactionClient,
  filters: readonly RegistryRowFilter[],
  path: string,
  kind: string,
  ctx: StepRunContext,
): Promise<StepRegistryRowFilter[]> {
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
export function extractRefRowId(
  hostValues: Readonly<Record<string, unknown>>,
  refField: string | null | undefined,
): string | null {
  if (!refField) return null;
  const fieldId = customFieldIdOfKey(refField);
  if (!fieldId) return null;
  const raw = hostValues[fieldId];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** Общий расчёт контекста, условий `where` и `refRowId` для update/delete шагов реестра. */
export async function resolveRegistryStepLookup(
  runner: StepRunner,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'update_registry_row' | 'delete_registry_row' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
  via: AutomationVia,
) {
  const { context, hostValues } = await buildRowContext(ctx, runtime, via);
  const resolvedWhere =
    step.scope === 'ref_field'
      ? []
      : await resolveRowFilters(runner, tx, step.where, path, step.kind, ctx);
  const refRowId = step.scope === 'ref_field' ? extractRefRowId(hostValues, step.refField) : null;
  return { context, resolvedWhere, refRowId };
}

/** Перехватывает доменную ошибку записи реестра и превращает её в `WORKFLOW_STEP_FAILED`. */
export async function guardRegistryWrite<T>(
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
