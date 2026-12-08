import type { WorkflowDocument, WorkflowTransitionRules } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LoadedWorkflow } from '../workflow/workflow.repository.js';
import {
  assertManagementOnlyConditions,
  assertNoNewOrModifiedTransitionSteps,
  canonicalJson,
  collectStepRouteTargets,
  extractTransitionSteps,
  parseStoredWorkflowRules,
  validatorKey,
} from './project-workflow-instance-restricted-utils.js';

export {
  canonicalJson,
  parseStoredWorkflowRules,
  validatorKey,
} from './project-workflow-instance-restricted-utils.js';

/** Признак перехода или действия со строгой политикой (`press`, валидаторы, условия, `transition`-шаг или `form.locks`). */
function hasStrictRules(
  rules: WorkflowTransitionRules,
  hasPress: boolean,
  form?: { enabled?: boolean; locks?: readonly unknown[] },
): boolean {
  return (
    hasPress ||
    rules.validators.length > 0 ||
    rules.conditions.length > 0 ||
    extractTransitionSteps(rules.steps).length > 0 ||
    Boolean(form?.enabled && (form.locks?.length ?? 0) > 0)
  );
}

/** Собирает защищённые целевые стадии: закрытые/выдающие результат, цели строгих переходов и недостижимые без них. */
function collectProtectedTargetStages(
  loaded: LoadedWorkflow,
  stageIdByCode: ReadonlyMap<string, string>,
): Set<string> {
  const protectedTargets = new Set<string>();
  for (const s of loaded.stages) {
    if (s.systemState === 'closed' || Boolean(s.resultIssued)) {
      protectedTargets.add(s.id);
    }
  }
  const openAdj = new Map<string, string[]>();
  const globalOpenTargets: string[] = [];
  for (const live of loaded.transitions) {
    if (hasStrictRules(live.rules, live.press !== null, live.form)) {
      protectedTargets.add(live.toStageId);
      for (const routeTarget of collectStepRouteTargets(live.rules.steps, stageIdByCode)) {
        protectedTargets.add(routeTarget);
      }
      continue;
    }
    if (live.fromStageId === null) {
      globalOpenTargets.push(live.toStageId);
    } else {
      const list = openAdj.get(live.fromStageId) ?? [];
      list.push(live.toStageId);
      openAdj.set(live.fromStageId, list);
    }
  }

  const reachable = new Set<string>(loaded.stages.filter((s) => s.isInitial).map((s) => s.id));
  const queue = [...reachable, ...globalOpenTargets];
  for (const id of globalOpenTargets) reachable.add(id);
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const next of openAdj.get(curr) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }
  for (const s of loaded.stages) {
    if (!reachable.has(s.id)) protectedTargets.add(s.id);
  }
  return protectedTargets;
}

/** Проверяет, что валидаторы, условия доступа (`conditions`), `steps` и `form` не ослаблены. */
function assertStrictRulesPreserved(
  liveRules: WorkflowTransitionRules,
  nextRules: WorkflowTransitionRules,
  liveForm?: unknown,
  nextForm?: unknown,
): void {
  const nextValidatorKeys = new Set(nextRules.validators.map(validatorKey));
  for (const v of liveRules.validators) {
    if (!nextValidatorKeys.has(validatorKey(v))) {
      throw DomainException.forbidden(
        'Cannot remove existing transition validators without workflow.manage',
      );
    }
  }
  if (canonicalJson(liveRules.conditions) !== canonicalJson(nextRules.conditions)) {
    throw DomainException.forbidden(
      'Cannot modify transition access conditions without workflow.manage',
    );
  }
  if (canonicalJson(liveRules.steps) !== canonicalJson(nextRules.steps)) {
    throw DomainException.forbidden(
      'Cannot modify steps of a protected transition or action without workflow.manage',
    );
  }
  if (liveForm !== undefined && canonicalJson(liveForm) !== canonicalJson(nextForm)) {
    throw DomainException.forbidden(
      'Cannot modify form or field locks of a protected transition or action without workflow.manage',
    );
  }
}

/**
 * Проверяет, что редактор экземплярного маршрута без `WORKFLOW_MANAGE` не обошёл защищённые
 * переходы, целевые/финальные стадии, выходы с закрытых/блокирующих стадий, глобальные переходы,
 * действия и правила `doc.rules` (#38 п.15 security).
 */
export function assertRestrictedEditorRulesPreserved(
  loaded: LoadedWorkflow,
  storedRulesRaw: unknown,
  doc: WorkflowDocument,
  actorId?: string,
  canManageProject = false,
): void {
  const liveStageById = new Map(loaded.stages.map((s) => [s.id, s] as const));
  const stageIdByCode = new Map(
    loaded.stages.filter((s) => s.code).map((s) => [s.code as string, s.id] as const),
  );
  const liveTrById = new Map(loaded.transitions.map((t) => [t.id, t] as const));
  const nextTrById = new Map(doc.transitions.map((t) => [t.id, t] as const));
  const protectedTargets = collectProtectedTargetStages(loaded, stageIdByCode);
  // Защищённые исходные стадии (закрытые, выдающие результат, с readOnlyFields и защищённые цели):
  // нельзя добавлять/перенаправлять выходы с них без `workflow.manage`.
  const protectedExitStages = new Set<string>(protectedTargets);
  for (const s of loaded.stages) {
    if (
      s.systemState === 'closed' ||
      Boolean(s.resultIssued) ||
      (s.readOnlyFields?.length ?? 0) > 0
    ) {
      protectedExitStages.add(s.id);
    }
  }

  for (const stage of doc.stages) {
    const prev = liveStageById.get(stage.id);
    if (!prev) {
      if (stage.systemState === 'closed' || stage.resultIssued || stage.isInitial) {
        throw DomainException.forbidden(
          'Cannot create new initial, closing or result-issuing stages without workflow.manage',
        );
      }
      continue;
    }
    if (Boolean(stage.isInitial) !== Boolean(prev.isInitial)) {
      throw DomainException.forbidden('Cannot change initial stage without workflow.manage');
    }
    if (
      (prev.systemState !== 'closed' && stage.systemState === 'closed') ||
      (!prev.resultIssued && Boolean(stage.resultIssued))
    ) {
      throw DomainException.forbidden(
        'Cannot convert an existing stage into closed or result-issuing without workflow.manage',
      );
    }
    if (
      protectedTargets.has(stage.id) &&
      (stage.systemState !== prev.systemState ||
        (stage.outcome ?? null) !== (prev.outcome ?? null) ||
        Boolean(stage.resultIssued) !== Boolean(prev.resultIssued))
    ) {
      throw DomainException.forbidden(
        'Cannot modify state or outcome of a protected stage without workflow.manage',
      );
    }
    const nextReadOnly = new Set(stage.readOnlyFields ?? []);
    if ((prev.readOnlyFields ?? []).some((f) => !nextReadOnly.has(f))) {
      throw DomainException.forbidden(
        'Cannot remove read-only field locks on stages without workflow.manage',
      );
    }
  }

  // Нельзя удалять существующие защищённые стадии (`closed`, `resultIssued` или с `readOnlyFields`).
  const nextStageIds = new Set(doc.stages.map((s) => s.id));
  for (const live of loaded.stages) {
    if (
      !nextStageIds.has(live.id) &&
      (protectedTargets.has(live.id) || protectedExitStages.has(live.id))
    ) {
      throw DomainException.forbidden('Cannot remove protected stages without workflow.manage');
    }
  }

  for (const live of loaded.transitions) {
    const liveProtected =
      hasStrictRules(live.rules, live.press !== null, live.form) ||
      protectedTargets.has(live.toStageId) ||
      live.fromStageId === null ||
      protectedExitStages.has(live.fromStageId) ||
      live.rules.steps.length > 0;
    if (!liveProtected) continue;
    const next = nextTrById.get(live.id);
    if (!next) {
      throw DomainException.forbidden(
        'Cannot remove transitions with protected gates or approval rounds without workflow.manage',
      );
    }
    if (next.fromStageId !== live.fromStageId || next.toStageId !== live.toStageId) {
      throw DomainException.forbidden(
        'Cannot redirect transitions with protected gates or approval rounds without workflow.manage',
      );
    }
    assertStrictRulesPreserved(live.rules, next.rules, live.form, next.form);
    if (live.press !== null && canonicalJson(next.press ?? null) !== canonicalJson(live.press)) {
      throw DomainException.forbidden(
        'Cannot modify collective approval settings without workflow.manage',
      );
    }
  }

  for (const next of doc.transitions) {
    const live = liveTrById.get(next.id);
    assertNoNewOrModifiedTransitionSteps(live?.rules.steps, next.rules.steps);
    if (!canManageProject) {
      assertManagementOnlyConditions(live?.rules.conditions, next.rules.conditions);
    }
    const routeTargets = collectStepRouteTargets(next.rules.steps, stageIdByCode);
    const touchesProtectedTarget =
      protectedTargets.has(next.toStageId) || routeTargets.some((id) => protectedTargets.has(id));
    const touchesProtectedExit =
      next.fromStageId === null || protectedExitStages.has(next.fromStageId);
    if (!touchesProtectedTarget && !touchesProtectedExit) continue;
    if (!live || live.toStageId !== next.toStageId || live.fromStageId !== next.fromStageId) {
      throw DomainException.forbidden(
        'Cannot add or redirect transitions touching protected or global stages without workflow.manage',
      );
    }
    assertStrictRulesPreserved(live.rules, next.rules, live.form, next.form);
  }

  const liveActById = new Map(loaded.actions.map((a) => [a.id, a] as const));
  const nextActById = new Map((doc.actions ?? []).map((a) => [a.id, a] as const));
  for (const next of doc.actions ?? []) {
    const live = liveActById.get(next.id);
    assertNoNewOrModifiedTransitionSteps(live?.rules.steps, next.rules.steps);
    if (!canManageProject) {
      assertManagementOnlyConditions(live?.rules.conditions, next.rules.conditions);
    }
  }
  for (const live of loaded.actions) {
    if (!hasStrictRules(live.rules, false, live.form)) continue;
    const next = nextActById.get(live.id);
    if (!next || next.stageId !== live.stageId) {
      throw DomainException.forbidden(
        'Cannot remove or move actions with protected gates without workflow.manage',
      );
    }
    assertStrictRulesPreserved(live.rules, next.rules, live.form, next.form);
  }

  const storedRules = parseStoredWorkflowRules(storedRulesRaw);
  const storedRulesById = new Map(storedRules.map((r) => [r.id, r] as const));
  const incomingRulesById = new Map((doc.rules ?? []).map((r) => [r.id, r] as const));
  if (!canManageProject && canonicalJson(doc.rules ?? []) !== canonicalJson(storedRules)) {
    throw DomainException.forbidden(
      'Cannot add or modify automation rules on a project you do not manage without workflow.manage',
    );
  }
  for (const nextRule of doc.rules ?? []) {
    assertNoNewOrModifiedTransitionSteps(storedRulesById.get(nextRule.id)?.steps, nextRule.steps);
  }
  for (const prevRule of storedRules) {
    if (actorId && prevRule.ownerId === actorId) continue;
    const nextRule = incomingRulesById.get(prevRule.id);
    if (!nextRule || canonicalJson(nextRule) !== canonicalJson(prevRule)) {
      throw DomainException.forbidden(
        'Cannot remove or modify system or foreign automation rules without workflow.manage',
      );
    }
  }
}
