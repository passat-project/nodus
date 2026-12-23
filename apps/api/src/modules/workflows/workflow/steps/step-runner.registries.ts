import {
  customFieldIdOfKey,
  type AutomationVia,
  type CatalogStep,
  type CustomFieldValue,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { ConditionRuntime } from '../conditions/evaluator.service.js';
import type { RegistryStepWriter } from '../../../registries/ports/registry-step-writer.port.js';
import type { WorkflowStepTargetRegistry } from './step-target.registry.js';
import type { StepReportEntry, StepRunContext, StepRunner } from './step-runner.service.js';
import { entry } from './step-runner.helpers.js';
import {
  buildRowContext,
  formulaFieldIds,
  guardRegistryWrite,
  resolveRegistryStepLookup,
} from './step-runner.registries-helpers.js';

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
  const stepValues: Record<string, CustomFieldValue> = {};
  for (const [fieldId, value] of Object.entries(computed.customFields ?? {})) {
    if (value !== null && value !== undefined) {
      stepValues[fieldId] = value as CustomFieldValue;
    }
  }
  // Пользовательский ввод формы реестра в окне нажатия (`form: true`, #557) передаётся отдельно:
  // писатель отфильтрует его по видимым слотам формы и исключит все поля из `step.writes`.
  const rawUserInput =
    step.form === true && step.id ? ctx.inputs?.[step.id]?.registryFields : undefined;
  const userValues: Record<string, CustomFieldValue> = {};
  if (rawUserInput) {
    for (const [fieldId, value] of Object.entries(rawUserInput)) {
      if (value !== null && value !== undefined) {
        userValues[fieldId] = value as CustomFieldValue;
      }
    }
  }
  const lockedFieldIds = step.writes
    .map((write) => customFieldIdOfKey(write.field))
    .filter((id): id is string => id !== null);
  const { context } = await buildRowContext(ctx, runtime, via);
  // В `trustedFieldIds` попадают ТОЛЬКО поля, реально вычисленные шагом (не пустые/null),
  // чтобы пользователь не мог подменить значение и обойти проверку видимости ссылок.
  const trustedFieldIds = formulaFieldIds(step.writes).filter(
    (fieldId) => stepValues[fieldId] !== undefined,
  );
  const hasUserValues = Object.keys(userValues).length > 0;
  await runner.consumeOps(tx, ctx, path, step.kind, 1);
  const created = await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
    writer.addRowFromStep(tx, {
      registryId: step.registryId,
      values: stepValues,
      ...(hasUserValues ? { userValues } : {}),
      ...(hasUserValues && lockedFieldIds.length > 0 ? { lockedFieldIds } : {}),
      context,
      ...(trustedFieldIds.length > 0 ? { trustedFieldIds } : {}),
    }),
  );

  // Сохранение ссылки на созданную строку в атрибут хоста или созданной задачи (#636, #557).
  if (step.saveToField) {
    const saveFieldId = customFieldIdOfKey(step.saveToField);
    const saveKind = step.saveTarget === 'last_created_task' ? 'task' : ctx.host.kind;
    const saveRecordId =
      step.saveTarget === 'last_created_task' ? ctx.state?.lastCreatedTask?.id : ctx.host.id;
    const saveTarget = targets.find(saveKind);
    if (saveFieldId && saveRecordId && saveTarget) {
      const triggerHost = ctx.triggerHost ?? ctx.host;
      const allowStageReadOnly =
        step.saveTarget === 'last_created_task' ||
        (saveKind === triggerHost.kind && saveRecordId === triggerHost.id);
      await guardRegistryWrite(runner, tx, ctx, path, step.kind, () =>
        saveTarget.writeFields(
          tx,
          saveRecordId,
          {
            customFields: { [saveFieldId]: created.id },
            trustedFieldIds: [saveFieldId],
            ...(allowStageReadOnly ? { allowStageReadOnly: true } : {}),
          },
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
  const { context, resolvedWhere, refRowId } = await resolveRegistryStepLookup(
    runner,
    tx,
    step,
    path,
    ctx,
    runtime,
    via,
  );
  // В `trustedFieldIds` попадают только реально вычисленные доверенные поля (не пустые).
  const trustedFieldIds = formulaFieldIds(step.writes).filter(
    (fieldId) => patchValues[fieldId] !== undefined && patchValues[fieldId] !== null,
  );
  await runner.consumeOps(tx, ctx, path, step.kind, 1);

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
  if (updated.length > 1) {
    await runner.consumeOps(tx, ctx, path, step.kind, updated.length - 1);
  }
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
  const { context, resolvedWhere, refRowId } = await resolveRegistryStepLookup(
    runner,
    tx,
    step,
    path,
    ctx,
    runtime,
    via,
  );
  await runner.consumeOps(tx, ctx, path, step.kind, 1);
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
  if (deleted.length > 1) {
    await runner.consumeOps(tx, ctx, path, step.kind, deleted.length - 1);
  }
  return {
    step: path,
    kind: step.kind,
    skipped: false,
    records: deleted.map((row) => ({ kind: 'registry_row', id: row.id })),
  };
}

/** Диспетчер шагов реестров (#636): добавление, изменение или удаление строк. */
export function runRegistryStep(
  runner: StepRunner,
  writer: RegistryStepWriter | undefined,
  targets: WorkflowStepTargetRegistry,
  tx: TransactionClient,
  step: Extract<
    CatalogStep,
    { kind: 'add_registry_row' | 'update_registry_row' | 'delete_registry_row' }
  >,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
  via: AutomationVia,
): Promise<StepReportEntry> {
  if (step.kind === 'add_registry_row') {
    return runAddRegistryRowStep(runner, writer, targets, tx, step, path, ctx, runtime, via);
  }
  if (step.kind === 'update_registry_row') {
    return runUpdateRegistryRowStep(runner, writer, tx, step, path, ctx, runtime, via);
  }
  return runDeleteRegistryRowStep(runner, writer, tx, step, path, ctx, runtime, via);
}
