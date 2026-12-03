import {
  ErrorCode,
  type AutomationVia,
  type CatalogStep,
  type CustomFieldValue,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { ConditionRuntime } from '../conditions/evaluator.service.js';
import type {
  RegistryStepWriter,
  StepRegistryRowContext,
} from '../../../registries/ports/registry-step-writer.port.js';
import type { StepReportEntry, StepRunContext, StepRunner } from './step-runner.service.js';
import { entry, reasonOf } from './step-runner.helpers.js';

/** Собирает контекст записи-хоста для шагов работы со строками реестров (#636). */
async function buildRowContext(
  ctx: StepRunContext,
  runtime: ConditionRuntime,
  via: AutomationVia,
): Promise<StepRegistryRowContext> {
  const hostSelection = await runtime.matching({ subject: { kind: 'self' }, where: [] });
  const hostRecord = hostSelection.records[0];
  const hostKind = ctx.host.kind === 'registry_row' ? 'task' : ctx.host.kind;
  return {
    hostKind,
    hostId: ctx.host.id,
    projectId: hostRecord?.projectId ?? null,
    nodeId: ctx.host.kind === 'node' ? ctx.host.id : (hostRecord?.nodeId ?? null),
    taskId: ctx.host.kind === 'task' ? ctx.host.id : null,
    letterId: ctx.host.kind === 'letter' ? ctx.host.id : null,
    actorId: ctx.actor.id,
    via,
  };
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
 * - записывает строку в реестр в той же транзакции, наследуя контекст
 *   (проект/папка/задача/письмо), выдавая номер счётчика и эмитя `registry.row_created` с `via`.
 */
export async function runAddRegistryRowStep(
  runner: StepRunner,
  writer: RegistryStepWriter | undefined,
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
  const context = await buildRowContext(ctx, runtime, via);
  const created = await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
    writer.addRowFromStep(tx, {
      registryId: step.registryId,
      values: customValues,
      context,
    }),
  );
  return {
    step: path,
    kind: step.kind,
    skipped: false,
    records: [{ kind: 'registry_row', id: created.id }],
  };
}

/**
 * Шаг «Изменить строку реестра» (#636):
 * - находит неаннулированные строки реестра в выбранной рамке (`self` | `folder` | `project`)
 *   по условиям `where` (`latest` — последнюю, `all` — все);
 * - обновляет значения; append-only реестр отвергается (422 → `WORKFLOW_STEP_FAILED`).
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
  const context = await buildRowContext(ctx, runtime, via);
  const updated = await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
    writer.updateMatchingRowsFromStep(tx, {
      registryId: step.registryId,
      scope: step.scope,
      where: step.where,
      match: step.match,
      values: patchValues,
      context,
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
