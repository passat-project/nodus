import {
  type CatalogStep,
  type StepFieldWrite,
  type StepPeople,
  type StepText,
  type WorkflowStep,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { AutomationContext } from '../../../../core/automation/automation-context.js';
import type { StepFieldValues } from '../../../../core/ports/workflow-step-target.port.js';
import type {
  ConditionHost,
  ConditionRecordData,
} from '../../../custom-fields/ports/condition-records.port.js';
import type { TransitionChoice } from '../../ports/workflow-engine.port.js';
import type { ConditionRuntime } from '../conditions/evaluator.service.js';
import { formOf } from './step-field-values.js';
import { entry } from './step-runner.helpers.js';
import type { StepReportEntry, StepRunContext } from './step-runner.service.js';
import type { WorkflowStepTargetRegistry } from './step-target.registry.js';

/** Обвязка исполнителя шагов, необходимая мутирующим шагам (#634). */
export interface StepMutationHost {
  select: (
    tx: TransactionClient,
    selection: Extract<CatalogStep, { kind: 'set_fields' }>['target'],
    path: string,
    kind: string,
    ctx: StepRunContext,
    runtime: ConditionRuntime,
  ) => Promise<ConditionRecordData[]>;
  values: (
    tx: TransactionClient,
    writes: readonly StepFieldWrite[],
    path: string,
    kind: string,
    ctx: Pick<StepRunContext, 'host' | 'triggerHost' | 'state' | 'actor' | 'trustHost'>,
  ) => Promise<StepFieldValues>;
  text: (
    tx: TransactionClient,
    text: StepText,
    path: string,
    kind: string,
    ctx: Pick<StepRunContext, 'host' | 'triggerHost' | 'actor' | 'trustHost'>,
    limit?: number,
  ) => Promise<string>;
  people: (tx: TransactionClient, host: ConditionHost, source: StepPeople) => Promise<string[]>;
  guard: (
    tx: TransactionClient,
    ctx: StepRunContext,
    path: string,
    kind: string,
    record: ConditionRecordData,
    fallback: 'field_invalid' | 'blocked',
    fn: () => Promise<void>,
  ) => Promise<void>;
  consumeOps: (
    tx: TransactionClient,
    ctx: Pick<StepRunContext, 'host' | 'actor' | 'budget'>,
    path: string,
    kind: string,
    count: number,
  ) => Promise<void>;
  failure: (
    tx: TransactionClient,
    ctx: Pick<StepRunContext, 'host' | 'actor'>,
    path: string,
    kind: string,
    reason: 'record_unsupported' | 'people_empty',
    record: ConditionRecordData | null,
  ) => Promise<Error>;
}

/**
 * Детерминированная сортировка записей по `id ASC` без зависимости от локали ОС
 * (защита от deadlock `40P01` при захвате `FOR UPDATE` на множестве целей).
 */
export function sortByIdAsc<T extends { id: string }>(records: readonly T[]): T[] {
  return [...records].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Исполнение шага `set_fields`: запись полей на выбранные цели в порядке `id ASC`. */
export async function runSetFieldsStep(
  host: StepMutationHost,
  targets: WorkflowStepTargetRegistry,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'set_fields' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
): Promise<StepReportEntry> {
  const records = sortByIdAsc(await host.select(tx, step.target, path, step.kind, ctx, runtime));
  await host.consumeOps(tx, ctx, path, step.kind, records.length);
  const values = await host.values(tx, step.writes, path, step.kind, ctx);
  const triggerHost = ctx.triggerHost ?? ctx.host;
  for (const record of records) {
    const target = targets.find(record.kind);
    if (!target) throw await host.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
    // Обход `readOnlyFields` разрешён только при записи шага в саму исходную задачу-триггер
    // (для чужих задач, в том числе через `for_each`, замороженные поля защищены).
    const isSelfTrigger =
      record.kind === 'task' && triggerHost.kind === 'task' && record.id === triggerHost.id;
    const writeValues = isSelfTrigger ? { ...values, allowStageReadOnly: true } : values;
    await host.guard(tx, ctx, path, step.kind, record, 'field_invalid', () =>
      target.writeFields(tx, record.id, writeValues, { actorId: ctx.actor.id }),
    );
  }
  return entry(path, step.kind, records);
}

/** Исполнение шага `set_participants`: смена ответственного/участников на целях. */
export async function runSetParticipantsStep(
  host: StepMutationHost,
  targets: WorkflowStepTargetRegistry,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'set_participants' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
): Promise<StepReportEntry> {
  const records = sortByIdAsc(await host.select(tx, step.target, path, step.kind, ctx, runtime));
  await host.consumeOps(tx, ctx, path, step.kind, records.length);
  const assignee = step.assignee ? await host.people(tx, ctx.host, step.assignee) : null;
  if (assignee !== null && assignee.length === 0) {
    throw await host.failure(tx, ctx, path, step.kind, 'people_empty', null);
  }
  const coexecutorIds = step.coexecutors ? await host.people(tx, ctx.host, step.coexecutors) : [];
  const observerIds = step.observers ? await host.people(tx, ctx.host, step.observers) : [];
  for (const record of records) {
    const target = targets.find(record.kind);
    if (!target?.changeParticipants) {
      throw await host.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
    }
    await host.guard(tx, ctx, path, step.kind, record, 'field_invalid', () =>
      target.changeParticipants!(
        tx,
        record.id,
        {
          ...(assignee ? { assigneeId: assignee[0]! } : {}),
          coexecutorIds,
          observerIds,
        },
        { actorId: ctx.actor.id },
      ),
    );
  }
  return entry(path, step.kind, records);
}

/** Исполнение шага `link_records`: связывание хоста-задачи с выбранными задачами. */
export async function runLinkRecordsStep(
  host: StepMutationHost,
  targets: WorkflowStepTargetRegistry,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'link_records' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
): Promise<StepReportEntry> {
  const target = targets.find(ctx.host.kind);
  if (ctx.host.kind !== 'task' || !target?.link) {
    throw await host.failure(tx, ctx, path, step.kind, 'record_unsupported', null);
  }
  const records = sortByIdAsc(
    (await host.select(tx, step.target, path, step.kind, ctx, runtime)).filter(
      (record) => record.id !== ctx.host.id,
    ),
  );
  await host.consumeOps(tx, ctx, path, step.kind, records.length);
  for (const record of records) {
    if (record.kind !== 'task') {
      throw await host.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
    }
    const [from, to] =
      step.direction === 'out' ? [ctx.host.id, record.id] : [record.id, ctx.host.id];
    await target.link(tx, from, to, step.relation, { actorId: ctx.actor.id });
  }
  return entry(path, step.kind, records);
}

/** Исполнение шага `transition`: каскадный перевод выбранных незакрытых записей. */
export async function runTransitionRecordsStep(
  host: StepMutationHost,
  tx: TransactionClient,
  step: Extract<WorkflowStep, { kind: 'transition' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
): Promise<StepReportEntry> {
  const selected = await host.select(tx, step.target, path, step.kind, ctx, runtime);
  const records: ConditionRecordData[] = [];
  for (const record of selected) {
    if (step.to.kind === 'button' && record.typeId !== step.to.typeId) continue;
    if (await runtime.isClosed(record)) continue;
    records.push(record);
  }
  const orderedRecords = sortByIdAsc(records);
  await host.consumeOps(tx, ctx, path, step.kind, orderedRecords.length);
  const values = await host.values(tx, step.writes, path, step.kind, ctx);
  const commentText =
    typeof step.comment === 'string'
      ? step.comment
      : await host.text(tx, step.comment, path, step.kind, ctx, 2000);
  const resultText = step.result
    ? await host.text(tx, step.result, path, step.kind, ctx, 5000)
    : undefined;
  const form = formOf(values, commentText, resultText);
  const choice: TransitionChoice =
    step.to.kind === 'button'
      ? { transitionId: step.to.transitionId }
      : { systemState: 'closed', outcome: step.to.outcome };
  for (const record of orderedRecords) {
    if (record.kind !== 'task' && record.kind !== 'letter' && record.kind !== 'project') {
      throw await host.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
    }
    const kind = record.kind;
    const inheritedChain = ctx.chain ?? AutomationContext.current()?.chain;
    await host.guard(tx, ctx, path, step.kind, record, 'blocked', () =>
      ctx.transition(tx, { kind, id: record.id }, choice, {
        ...(form ? { form } : {}),
        depth: ctx.depth + 1,
        runSteps: step.runTargetSteps,
        ...(inheritedChain !== undefined ? { chain: inheritedChain } : {}),
        ...(ctx.budget ? { budget: ctx.budget } : {}),
        ...(ctx.sharedCache ? { sharedCache: ctx.sharedCache } : {}),
      }),
    );
  }
  return entry(path, step.kind, orderedRecords);
}

/** Исполнение шага `for_each`: запускает вложенные шаги для каждой выбранной записи в `id ASC`. */
export async function runForEachStep(
  host: StepMutationHost & {
    runOne: (
      tx: TransactionClient,
      step: Extract<CatalogStep, { kind: 'for_each' }>['steps'][number],
      path: string,
      ctx: StepRunContext,
    ) => Promise<StepReportEntry[]>;
  },
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'for_each' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
): Promise<StepReportEntry[]> {
  const rawRecords = sortByIdAsc(await host.select(tx, step.target, path, step.kind, ctx, runtime));
  // Defense-in-depth (#856): при запуске `for_each` из проекта или папки исключаем
  // конфиденциальные и `restricted`-записи, чтобы вложенный `trustHost: true` не
  // мог слить закрытые данные в открытую папку или реестр.
  const isProjectOrNodeHost = ctx.host.kind === 'project' || ctx.host.kind === 'node';
  const records = isProjectOrNodeHost
    ? rawRecords.filter((rec) => !rec.confidential && !rec.restricted)
    : rawRecords;
  await host.consumeOps(tx, ctx, path, step.kind, records.length);
  const report: StepReportEntry[] = [entry(path, step.kind, records)];
  for (const record of records) {
    if (record.kind !== 'task' && record.kind !== 'letter' && record.kind !== 'project') {
      throw await host.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
    }
    const nested: StepRunContext = {
      ...ctx,
      host: { kind: record.kind, id: record.id },
      triggerHost: ctx.triggerHost ?? ctx.host,
      trustHost: true,
      inputs: undefined,
      // Изолируем состояние цепочки (`lastCreatedTask`) на каждую итерацию `for_each`,
      // чтобы задача из итерации 1 не протекала в шаги итерации 2.
      state: {},
    };
    for (const [index, child] of step.steps.entries()) {
      report.push(...(await host.runOne(tx, child, `${path}.${index + 1}`, nested)));
    }
  }
  return report;
}

/** Исполнение шага `create_folders_from_tree` (#468): создаёт папки по дереву проекта.
 *  В режиме автоматики без окна (`projectComposition` отсутствует) передаётся `{ folders: [] }`,
 *  чтобы автоматически создались корневые и вложенные папки узлов `always`. */
export async function runCreateFoldersFromTreeStep(
  targets: WorkflowStepTargetRegistry,
  tx: TransactionClient,
  stepKind: string,
  path: string,
  ctx: StepRunContext,
  host?: Pick<StepMutationHost, 'consumeOps'>,
): Promise<StepReportEntry> {
  if (ctx.host.kind !== 'project') {
    return { step: path, kind: stepKind, skipped: true, records: [] };
  }
  const target = targets.find('project');
  if (!target?.createFoldersFromTree) {
    return { step: path, kind: stepKind, skipped: true, records: [] };
  }
  const createdIds = await target.createFoldersFromTree(
    tx,
    ctx.host.id,
    ctx.projectComposition ?? { folders: [] },
    ctx.actor,
  );
  if (createdIds.length > 0 && host) {
    await host.consumeOps(tx, ctx, path, stepKind, createdIds.length);
  }
  return {
    step: path,
    kind: stepKind,
    skipped: createdIds.length === 0,
    records: createdIds.map((id) => ({ kind: 'node', id })),
  };
}
