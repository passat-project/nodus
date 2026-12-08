import {
  workflowRuleSchema,
  type WorkflowDocument,
  type WorkflowRule,
  type WorkflowTransitionRules,
} from '@nodus/contracts';
import { z } from 'zod';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LoadedWorkflow } from '../workflow/workflow.repository.js';

/**
 * Каноническая JSON-сериализация с рекурсивной сортировкой ключей объектов:
 * устраняет расхождение порядка ключей между PostgreSQL `jsonb` и Zod-объектами.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Разбирает массив правил `workflow.rules` из JSONB, отбрасывая невалидные строки. */
export function parseStoredWorkflowRules(raw: unknown): WorkflowRule[] {
  const parsed = z.array(workflowRuleSchema).safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** Ключ сопоставления валидаторов без поля `override` (которое маскируется при чтении). */
export function validatorKey(v: WorkflowTransitionRules['validators'][number]): string {
  const copy = { ...(v as Record<string, unknown>) };
  delete copy.override;
  return canonicalJson(copy);
}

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

/** Рекурсивно собирает целевые стадии шагов `route_if` и коды `route_if_accept_required` (включая `for_each`). */
function collectStepRouteTargets(
  steps: readonly unknown[] | undefined,
  stageIdByCode?: ReadonlyMap<string, string>,
): string[] {
  const targets: string[] = [];
  if (!Array.isArray(steps)) return targets;
  for (const raw of steps) {
    if (!raw || typeof raw !== 'object') continue;
    const step = raw as Record<string, unknown>;
    if (step.kind === 'route_if' && typeof step.toStageId === 'string') {
      targets.push(step.toStageId);
    } else if (step.kind === 'route_if_accept_required' && typeof step.stageCode === 'string') {
      const mapped = stageIdByCode?.get(step.stageCode);
      if (mapped) targets.push(mapped);
    }
    if (Array.isArray(step.steps)) {
      targets.push(...collectStepRouteTargets(step.steps, stageIdByCode));
    }
  }
  return targets;
}

/**
 * Рекурсивно извлекает все шаги `kind === 'transition'` с сохранением контекста обёрток (`for_each`:
 * `condition`, `target`), чтобы нельзя было вынести `transition` наружу или ослабить фильтр цикла.
 */
function extractTransitionSteps(steps: readonly unknown[] | undefined): unknown[] {
  const out: unknown[] = [];
  if (!Array.isArray(steps)) return out;
  for (const raw of steps) {
    if (!raw || typeof raw !== 'object') continue;
    const step = raw as Record<string, unknown>;
    if (step.kind === 'transition') {
      out.push(step);
      continue;
    }
    if (Array.isArray(step.steps)) {
      const nested = extractTransitionSteps(step.steps);
      if (nested.length > 0) {
        out.push({
          kind: step.kind,
          condition: step.condition ?? null,
          target: step.target ?? null,
          steps: nested,
        });
      }
    }
  }
  return out;
}

/** Запрещает без `workflow.manage` добавлять или изменять шаги `kind === 'transition'` (обход `conditions`/вех). */
function assertNoNewOrModifiedTransitionSteps(
  liveSteps: readonly unknown[] | undefined,
  nextSteps: readonly unknown[] | undefined,
): void {
  const liveSig = canonicalJson(extractTransitionSteps(liveSteps));
  const nextSig = canonicalJson(extractTransitionSteps(nextSteps));
  if (liveSig !== nextSig) {
    throw DomainException.forbidden(
      'Cannot add or modify automatic transition steps without workflow.manage',
    );
  }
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
 * переходы, целевые/финальные стадии, действия и чужие/системные правила `doc.rules`.
 */
export function assertRestrictedEditorRulesPreserved(
  loaded: LoadedWorkflow,
  storedRulesRaw: unknown,
  doc: WorkflowDocument,
  actorId?: string,
): void {
  const liveStageById = new Map(loaded.stages.map((s) => [s.id, s] as const));
  const stageIdByCode = new Map(
    loaded.stages.filter((s) => s.code).map((s) => [s.code as string, s.id] as const),
  );
  const liveTrById = new Map(loaded.transitions.map((t) => [t.id, t] as const));
  const nextTrById = new Map(doc.transitions.map((t) => [t.id, t] as const));
  const protectedTargets = collectProtectedTargetStages(loaded, stageIdByCode);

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
    // Запрет обходного закрытия/выдачи результата или снятия `readOnlyFields` на существующих стадиях.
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

  for (const live of loaded.transitions) {
    if (!hasStrictRules(live.rules, live.press !== null, live.form)) continue;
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
    const routeTargets = collectStepRouteTargets(next.rules.steps, stageIdByCode);
    const touchesProtected =
      protectedTargets.has(next.toStageId) || routeTargets.some((id) => protectedTargets.has(id));
    if (!touchesProtected) continue;
    if (!live || live.toStageId !== next.toStageId || live.fromStageId !== next.fromStageId) {
      throw DomainException.forbidden(
        'Cannot add or redirect transitions into a protected stage without workflow.manage',
      );
    }
    // Любой переход в защищённую стадию (напрямую или через `route_if`) обязан сохранять правила, шаги и форму.
    assertStrictRulesPreserved(live.rules, next.rules, live.form, next.form);
  }

  const liveActById = new Map(loaded.actions.map((a) => [a.id, a] as const));
  const nextActById = new Map((doc.actions ?? []).map((a) => [a.id, a] as const));
  for (const next of doc.actions ?? []) {
    assertNoNewOrModifiedTransitionSteps(liveActById.get(next.id)?.rules.steps, next.rules.steps);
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
