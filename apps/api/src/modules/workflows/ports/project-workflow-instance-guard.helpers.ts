import {
  checkWorkflowDocument,
  ErrorCode,
  type WorkflowDocument,
  type WorkflowTransitionRules,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LoadedWorkflow } from '../workflow/workflow.repository.js';
import { serverChecksOf } from '../workflow/editor/publish-checks.js';

/** Опции защитной проверки сохранения экземплярного маршрута проекта (#38 п.15). */
export interface InstanceWorkflowGuardOptions {
  projectId: string;
  baseVersion: number;
  passedStageIds: readonly string[];
  currentStageId: string;
  canManageWorkflows: boolean;
}

/**
 * Проверяет инварианты безопасности и целостности при сохранении экземплярного
 * `Workflow` идущего проекта (`PUT /projects/:id/scheme`, #38 п.15):
 * 1. Строгое владение `meta.kind === 'project' && meta.ownerId === projectId` (нельзя затереть общий маршрут типа).
 * 2. Оптимистичная блокировка `baseVersion === meta.version`.
 * 3. `serverChecksOf` + `checkWorkflowDocument` (запрет чужих UUID, 0/>1 начальных, висячих `fromStageId`/`toStageId`).
 * 4. Неизменяемость `currentStageId` (`systemState`/`outcome`/`readOnlyFields`) и `passedStageIds`.
 * 5. Защита открытых раундов коллективного согласования (`press`) от правки правил/цели/архивации.
 */
export async function assertProjectInstanceWorkflowSafe(params: {
  tx: TransactionClient;
  meta: { kind: string; ownerId: string | null; version: number };
  loaded: LoadedWorkflow;
  doc: WorkflowDocument;
  opts: InstanceWorkflowGuardOptions;
}): Promise<void> {
  const { tx, meta, loaded, doc, opts } = params;

  if (meta.kind !== 'project' || meta.ownerId !== opts.projectId) {
    throw DomainException.forbidden('Workflow does not belong to this project instance');
  }
  if (meta.version !== opts.baseVersion) {
    throw new DomainException(
      ErrorCode.WORKFLOW_VERSION_CONFLICT,
      'Project workflow version conflict',
      { expected: opts.baseVersion, actual: meta.version },
      409,
    );
  }

  // Серверные и доменные проверки документа маршрута (422 при ошибках).
  serverChecksOf(loaded, doc, []);
  const docProblems = checkWorkflowDocument(doc, { category: 'project' }).filter(
    (p) => p.severity === 'error',
  );
  if (docProblems.length > 0) {
    throw new DomainException(ErrorCode.WORKFLOW_INVALID, 'Project workflow document is invalid', {
      problems: docProblems,
    });
  }

  const existingStages = new Map(loaded.stages.map((s) => [s.id, s] as const));
  const incomingStageById = new Map(doc.stages.map((s) => [s.id, s] as const));

  // Текущая стадия не может быть удалена и не может менять системное состояние, итог и readOnlyFields.
  const prevCurrent = existingStages.get(opts.currentStageId);
  const nextCurrent = incomingStageById.get(opts.currentStageId);
  if (
    !nextCurrent ||
    (prevCurrent &&
      (nextCurrent.systemState !== prevCurrent.systemState ||
        (nextCurrent.outcome ?? null) !== (prevCurrent.outcome ?? null) ||
        JSON.stringify(nextCurrent.readOnlyFields ?? []) !==
          JSON.stringify(prevCurrent.readOnlyFields ?? [])))
  ) {
    throw new DomainException(
      ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
      'Current project stage cannot be removed or have its state/read-only fields modified',
      { stageId: opts.currentStageId },
      409,
    );
  }

  // Пройденные стадии нельзя удалять или изменять их ключевые свойства.
  for (const passedId of opts.passedStageIds) {
    const prev = existingStages.get(passedId);
    if (!prev) continue;
    const next = incomingStageById.get(passedId);
    if (
      !next ||
      next.name !== prev.name ||
      next.systemState !== prev.systemState ||
      (next.outcome ?? null) !== (prev.outcome ?? null)
    ) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Passed project stage cannot be edited or removed',
        { stageId: passedId },
        409,
      );
    }
  }

  // Проверка открытых раундов коллективных кнопок (`press`): нельзя архивировать или менять цель/правила.
  await assertNoOpenPressModified(tx, opts.projectId, loaded, doc);

  // Без права `WORKFLOW_MANAGE` нельзя удалять существующие гейты/валидаторы или менять `press` и `decider_in`.
  if (!opts.canManageWorkflows) {
    assertRestrictedEditorRulesPreserved(loaded, doc);
  }
}

/**
 * Восстанавливает серверные политики `validators[].override` для редактора без `WORKFLOW_MANAGE`,
 * т.к. `GET /projects/:id/scheme` маскирует список обходчиков `override`.
 */
export function mergePreservedOverrides(
  prevRules: WorkflowTransitionRules | undefined,
  nextRules: WorkflowTransitionRules,
  canManageWorkflows: boolean,
): WorkflowTransitionRules {
  if (canManageWorkflows || !prevRules) return nextRules;
  const prevByKey = new Map<string, WorkflowTransitionRules['validators'][number]>();
  for (const v of prevRules.validators) {
    prevByKey.set(validatorKey(v), v);
  }
  return {
    ...nextRules,
    validators: nextRules.validators.map((v) => {
      const prev = prevByKey.get(validatorKey(v));
      if (!prev || !('override' in prev)) return v;
      return { ...v, override: prev.override } as typeof v;
    }),
  };
}

/** Проверяет, что пользователь без `WORKFLOW_MANAGE` не ослабил существующие валидаторы, `decider_in` или `press`. */
function assertRestrictedEditorRulesPreserved(loaded: LoadedWorkflow, doc: WorkflowDocument): void {
  const nextTrById = new Map(doc.transitions.map((t) => [t.id, t] as const));
  for (const live of loaded.transitions) {
    const next = nextTrById.get(live.id);
    const hasStrictPolicy =
      live.press !== null ||
      live.rules.validators.length > 0 ||
      live.rules.conditions.some((c) => c.kind === 'decider_in');
    if (!hasStrictPolicy) continue;
    if (!next) {
      throw DomainException.forbidden(
        'Cannot remove transitions with protected gates or approval rounds without workflow.manage',
      );
    }
    const nextValidatorKeys = new Set(next.rules.validators.map(validatorKey));
    for (const v of live.rules.validators) {
      if (!nextValidatorKeys.has(validatorKey(v))) {
        throw DomainException.forbidden(
          'Cannot remove existing transition validators without workflow.manage',
        );
      }
    }
    if (live.press !== null && JSON.stringify(next.press ?? null) !== JSON.stringify(live.press)) {
      throw DomainException.forbidden(
        'Cannot modify collective approval settings without workflow.manage',
      );
    }
    const prevDeciders = live.rules.conditions.filter((c) => c.kind === 'decider_in');
    const nextDeciders = next.rules.conditions.filter((c) => c.kind === 'decider_in');
    if (JSON.stringify(prevDeciders) !== JSON.stringify(nextDeciders)) {
      throw DomainException.forbidden(
        'Cannot modify transition decider restrictions without workflow.manage',
      );
    }
  }
}

/** Ключ сопоставления валидаторов без поля `override` (которое маскируется при чтении). */
function validatorKey(v: WorkflowTransitionRules['validators'][number]): string {
  const copy = { ...(v as Record<string, unknown>) };
  delete copy.override;
  return JSON.stringify(copy);
}

/** Проверяет отсутствие открытых раундов коллективного согласования на затронутых переходах. */
async function assertNoOpenPressModified(
  tx: TransactionClient,
  projectId: string,
  loaded: LoadedWorkflow,
  doc: WorkflowDocument,
): Promise<void> {
  if (!tx.pressRound?.findMany) return;
  const openRounds = await tx.pressRound.findMany({
    where: { entityKind: 'project', entityId: projectId, completedAt: null, cancelledAt: null },
    select: { transitionId: true },
  });
  if (openRounds.length === 0) return;
  const openSet = new Set(openRounds.map((r) => r.transitionId));
  const nextTrById = new Map(doc.transitions.map((t) => [t.id, t] as const));
  const touched: string[] = [];
  for (const live of loaded.transitions) {
    if (!openSet.has(live.id)) continue;
    const next = nextTrById.get(live.id);
    if (
      !next ||
      next.fromStageId !== live.fromStageId ||
      next.toStageId !== live.toStageId ||
      JSON.stringify(next.rules) !== JSON.stringify(live.rules)
    ) {
      touched.push(live.id);
    }
  }
  if (touched.length > 0) {
    throw new DomainException(ErrorCode.CONFLICT, 'Press rounds are open for changed buttons', {
      transitionIds: touched,
    });
  }
}
