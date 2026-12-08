import {
  checkWorkflowDocument,
  DEFAULT_GATE_OVERRIDE,
  ErrorCode,
  hasConditionFormulas,
  type CustomFieldDefinition,
  type WorkflowDocument,
  type WorkflowRule,
  type WorkflowTransitionRules,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LoadedWorkflow } from '../workflow/workflow.repository.js';
import { serverChecksOf } from '../workflow/editor/publish-checks.js';
import {
  checkWorkflowFormulas,
  hasSlotFormulas,
} from '../workflow/editor/workflow-formula-checks.js';
import {
  assertRestrictedEditorRulesPreserved,
  canonicalJson,
  parseStoredWorkflowRules,
  validatorKey,
} from './project-workflow-instance-restricted.helpers.js';

export {
  canonicalJson,
  parseStoredWorkflowRules,
} from './project-workflow-instance-restricted.helpers.js';

/** Опции защитной проверки сохранения экземплярного маршрута проекта (#38 п.15). */
export interface InstanceWorkflowGuardOptions {
  projectId: string;
  baseVersion: number;
  passedStageIds: readonly string[];
  currentStageId: string;
  canManageWorkflows: boolean;
  /** Идентификатор актёра, сохраняющего схему (для защиты чужих/системных `doc.rules`). */
  actorId?: string;
  /** Имеет ли актёр права управления этим проектом (РП или `project.manage`). */
  canManageProject?: boolean;
  /** Активные определения атрибутов портала для проверки ссылок и формул слотов. */
  customFieldDefinitions?: readonly CustomFieldDefinition[];
}

/**
 * Возвращает подмножество правил `doc.rules`, добавленных или изменённых актёром
 * (неизменённые существующие чужие/системные правила исключаются из проверки `ownerId`).
 */
export function changedOrNewRulesForAccessCheck(
  storedRulesRaw: unknown,
  incomingRules: readonly WorkflowRule[],
  actorId: string,
): WorkflowRule[] {
  const prevById = new Map(parseStoredWorkflowRules(storedRulesRaw).map((r) => [r.id, r] as const));
  return incomingRules.filter((rule) => {
    const prev = prevById.get(rule.id);
    if (!prev) return true;
    if (prev.ownerId === actorId) return true;
    return canonicalJson(prev) !== canonicalJson(rule);
  });
}

/**
 * Проверяет инварианты безопасности и целостности при сохранении экземплярного
 * `Workflow` идущего проекта (`PUT /projects/:id/scheme`, #38 п.15):
 * 1. Строгое владение `meta.kind === 'project' && meta.ownerId === projectId`.
 * 2. Оптимистичная блокировка `baseVersion === meta.version`.
 * 3. `serverChecksOf`, `checkWorkflowDocument` и `checkWorkflowFormulas` (слоты и условия).
 * 4. Неизменяемость `currentStageId` и `passedStageIds`.
 * 5. Защита открытых раундов `press` от правки правил, `press`, цели и архивации.
 * 6. Без `WORKFLOW_MANAGE`: защита переходов/действий со строгими политиками,
 *    целевых/финальных стадий и чужих/системных `doc.rules`.
 */
export async function assertProjectInstanceWorkflowSafe(params: {
  tx: TransactionClient;
  meta: { kind: string; ownerId: string | null; version: number; rules?: unknown };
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

  serverChecksOf(loaded, doc, []);
  const defs = opts.customFieldDefinitions;
  const docProblems = checkWorkflowDocument(doc, {
    category: 'project',
    ...(defs
      ? {
          customFields: { active: new Set(defs.map((d) => d.id)) },
          definitions: defs.map((d) => ({ id: d.id, type: d.type, settings: d.settings })),
        }
      : {}),
  }).filter((p) => p.severity === 'error');
  const formulaProblems =
    defs && (hasSlotFormulas(doc) || hasConditionFormulas(doc))
      ? checkWorkflowFormulas(doc, { category: 'project', definitions: defs }).filter(
          (p) => p.severity === 'error',
        )
      : [];
  if (docProblems.length > 0 || formulaProblems.length > 0) {
    throw new DomainException(ErrorCode.WORKFLOW_INVALID, 'Project workflow document is invalid', {
      problems: [...docProblems, ...formulaProblems],
    });
  }

  assertStagesPreserved(loaded, doc, opts);
  await assertNoOpenPressModified(tx, opts.projectId, loaded, doc, opts.canManageWorkflows);
  if (!opts.canManageWorkflows) {
    assertRestrictedEditorRulesPreserved(
      loaded,
      meta.rules,
      doc,
      opts.actorId,
      opts.canManageProject ?? false,
    );
  }
}

/**
 * Восстанавливает серверные политики `validators[].override` для редактора без `WORKFLOW_MANAGE`.
 * Клиентский `override` без `WORKFLOW_MANAGE` никогда не принимается: для совпавшего валидатора
 * сохраняется серверное значение, для нового (или без явного поля в БД) — `DEFAULT_GATE_OVERRIDE`.
 */
export function mergePreservedOverrides(
  prevRules: WorkflowTransitionRules | undefined,
  nextRules: WorkflowTransitionRules,
  canManageWorkflows: boolean,
): WorkflowTransitionRules {
  if (canManageWorkflows) return nextRules;
  const prevByKey = new Map<string, WorkflowTransitionRules['validators'][number]>();
  for (const v of prevRules?.validators ?? []) {
    prevByKey.set(validatorKey(v), v);
  }
  return {
    ...nextRules,
    validators: nextRules.validators.map((v) => {
      if (v.kind !== 'records' && v.kind !== 'formula') return v;
      const prev = prevByKey.get(validatorKey(v));
      const preserved =
        prev && 'override' in prev && prev.override ? prev.override : { ...DEFAULT_GATE_OVERRIDE };
      return { ...v, override: preserved } as typeof v;
    }),
  };
}

/** Проверяет неизменяемость текущей и пройденных стадий идущего проекта. */
function assertStagesPreserved(
  loaded: LoadedWorkflow,
  doc: WorkflowDocument,
  opts: InstanceWorkflowGuardOptions,
): void {
  const existingStages = new Map(loaded.stages.map((s) => [s.id, s] as const));
  const incomingStageById = new Map(doc.stages.map((s) => [s.id, s] as const));

  const prevCurrent = existingStages.get(opts.currentStageId);
  const nextCurrent = incomingStageById.get(opts.currentStageId);
  if (
    !nextCurrent ||
    (prevCurrent &&
      (nextCurrent.systemState !== prevCurrent.systemState ||
        (nextCurrent.outcome ?? null) !== (prevCurrent.outcome ?? null) ||
        Boolean(nextCurrent.resultIssued) !== Boolean(prevCurrent.resultIssued) ||
        canonicalJson(nextCurrent.readOnlyFields ?? []) !==
          canonicalJson(prevCurrent.readOnlyFields ?? [])))
  ) {
    throw new DomainException(
      ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
      'Current project stage cannot be removed or have its state/read-only fields modified',
      { stageId: opts.currentStageId },
      409,
    );
  }

  for (const passedId of opts.passedStageIds) {
    const prev = existingStages.get(passedId);
    if (!prev) continue;
    const next = incomingStageById.get(passedId);
    if (
      !next ||
      next.name !== prev.name ||
      next.systemState !== prev.systemState ||
      (next.outcome ?? null) !== (prev.outcome ?? null) ||
      Boolean(next.resultIssued) !== Boolean(prev.resultIssued)
    ) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Passed project stage cannot be edited or removed',
        { stageId: passedId },
        409,
      );
    }
  }
}

/** Проверяет отсутствие открытых раундов коллективного согласования на затронутых переходах. */
async function assertNoOpenPressModified(
  tx: TransactionClient,
  projectId: string,
  loaded: LoadedWorkflow,
  doc: WorkflowDocument,
  canManageWorkflows: boolean,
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
    const effectiveNextRules = next
      ? mergePreservedOverrides(live.rules, next.rules, canManageWorkflows)
      : null;
    if (
      !next ||
      next.fromStageId !== live.fromStageId ||
      next.toStageId !== live.toStageId ||
      canonicalJson(next.press ?? null) !== canonicalJson(live.press ?? null) ||
      canonicalJson(effectiveNextRules) !== canonicalJson(live.rules)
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
