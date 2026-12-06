import {
  ErrorCode,
  STEP_LIMITS,
  type AutomationVia,
  type StepFailureDetails,
  type StepFailureReason,
  type StepText,
} from '@nodus/contracts';

import { Prisma } from '../../../../generated/prisma/client.js';
import { AutomationContext } from '../../../../core/automation/automation-context.js';
import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import {
  formulaHostFromSnapshot,
  type ConditionRecordData,
} from '../../../custom-fields/ports/condition-records.port.js';
import type { FormulaCells } from '../../../custom-fields/ports/formula-cells.port.js';
import type { ConditionEvaluator } from '../conditions/evaluator.service.js';
import type { StepRunContext } from './step-runner.service.js';

/** Запись-заготовка для причины отказа (видимость считается по id). */
export const EMPTY_RECORD: ConditionRecordData = {
  kind: 'task',
  id: '',
  name: '',
  typeId: null,
  stageId: null,
  values: {},
  projectId: null,
  parentId: null,
  nodeId: null,
};

export function entry(path: string, kind: string, records: readonly ConditionRecordData[]) {
  return {
    step: path,
    kind,
    skipped: false,
    records: records.map((record) => ({ kind: record.kind, id: record.id })),
  };
}

export function reasonOf(error: DomainException, fallback: StepFailureReason): StepFailureReason {
  if (error.details?.['reason'] === 'too_many_records') return 'too_many_records';
  switch (error.code) {
    case ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED:
      return 'no_transition';
    case ErrorCode.WORKFLOW_TRANSITION_BLOCKED:
      return 'blocked';
    case ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID:
      return 'window_incomplete';
    case ErrorCode.VALIDATION_FAILED:
    case ErrorCode.FORMULA_CELL_LOCKED:
      return 'field_invalid';
    default:
      return fallback;
  }
}

/** Текст причины цели: подписи непройденных проверок кнопки, иначе сообщение. */
export function detailOf(error: DomainException): string {
  const reasons = (error.details?.['reasons'] ?? error.details?.['blockedBy']) as
    { title?: string; kind?: string }[] | undefined;
  const titles = (reasons ?? []).map((reason) => reason.title).filter(Boolean);
  return (titles.length > 0 ? titles.join('; ') : error.message).slice(0, 300);
}

/** Собирает метку `AutomationVia` для контекста исполнения шага с сохранением цепочки `chain`. */
export function buildStepVia(
  ctx: Pick<StepRunContext, 'owner' | 'host' | 'actor' | 'chain'>,
  cascade: boolean,
): AutomationVia {
  const inheritedChain = ctx.chain ?? AutomationContext.current()?.chain;
  if (ctx.owner.kind === 'rule') {
    return {
      kind: 'rule',
      ruleId: ctx.owner.id,
      ruleName: ctx.owner.name,
      sourceKind: ctx.host.kind,
      sourceId: ctx.host.id,
      cascade,
      // Цепочка правил: следующее правило увидит глубину на единицу больше.
      chain: inheritedChain ?? 1,
    };
  }
  return {
    kind: 'step',
    buttonKind: ctx.owner.buttonKind,
    buttonId: ctx.owner.id,
    buttonName: ctx.owner.name,
    sourceKind: ctx.host.kind,
    sourceId: ctx.host.id,
    actorId: ctx.actor.id,
    cascade,
    // Сохраняем глубину цепочки правил, если шаг кнопки вызван из правила через `runTargetSteps`.
    ...(inheritedChain !== undefined ? { chain: inheritedChain } : {}),
  };
}

/** Формирует доменную ошибку `WORKFLOW_STEP_FAILED` с маскировкой невидимой записи (I9). */
export async function buildStepFailure(
  conditions: ConditionEvaluator,
  tx: TransactionClient,
  ctx: Pick<StepRunContext, 'host' | 'actor'>,
  path: string,
  kind: string,
  reason: StepFailureReason,
  record: ConditionRecordData | null,
  cause?: DomainException,
): Promise<DomainException> {
  let visible = false;
  if (record) {
    const runtime = await conditions.runtime(tx, ctx.host, ctx.actor);
    visible = (await runtime.visibleOf([record])).has(record.id);
  }
  const details: StepFailureDetails = {
    step: path,
    stepKind: kind,
    reason,
    record:
      record && visible
        ? {
            id: record.id,
            entityKind: record.kind as NonNullable<StepFailureDetails['record']>['entityKind'],
            name: record.name,
          }
        : null,
    hiddenRecord: record !== null && !visible,
    ...(cause && visible ? { detail: detailOf(cause) } : {}),
  };
  return new DomainException(ErrorCode.WORKFLOW_STEP_FAILED, `Step ${path} failed: ${reason}`, {
    ...details,
  });
}

/** Вычисляет текстовое выражение шага (статический текст или формула по хосту/триггеру). */
export async function evaluateStepText(
  cells: FormulaCells,
  fail: (reason: StepFailureReason) => Promise<DomainException>,
  tx: TransactionClient,
  text: StepText,
  ctx: Pick<StepRunContext, 'host' | 'triggerHost' | 'actor' | 'trustHost'>,
  limit: number = STEP_LIMITS.text,
): Promise<string> {
  if (text.kind === 'text') return text.text.trim();
  const evalHost = text.source === 'trigger' && ctx.triggerHost ? ctx.triggerHost : ctx.host;
  const hostData = formulaHostFromSnapshot(evalHost);
  const computed = await cells.evaluate(evalHost.kind, evalHost.id, text.formula, {
    actor: ctx.actor,
    tx,
    ...(ctx.trustHost || text.source === 'trigger' ? { trustHost: true } : {}),
    ...(hostData ? { hostData } : {}),
  });
  if (computed.error !== null) throw await fail('formula_error');
  const value = computed.value;
  return (value === null || value === undefined ? '' : String(value)).trim().slice(0, limit);
}

/** Перехватывает доменную ошибку или ошибку валидации Prisma при мутации цели шага. */
export async function guardStepRecord(
  fail: (reason: StepFailureReason, cause?: DomainException) => Promise<DomainException>,
  fallback: StepFailureReason,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof DomainException) {
      if (error.code === ErrorCode.WORKFLOW_STEP_FAILED) throw error;
      throw await fail(reasonOf(error, fallback), error);
    }
    // Prisma-валидация (значение не того вида дошло до записи) — тот же отказ «поле негодно».
    if (!(error instanceof Prisma.PrismaClientValidationError)) throw error;
    throw await fail('field_invalid');
  }
}
