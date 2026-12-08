import {
  checkWorkflowDocument,
  DEFAULT_GATE_OVERRIDE,
  ErrorCode,
  workflowRuleSchema,
  type CustomFieldDefinition,
  type WorkflowDocument,
  type WorkflowRule,
  type WorkflowTransitionRules,
} from '@nodus/contracts';
import { z } from 'zod';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LoadedWorkflow } from '../workflow/workflow.repository.js';
import { serverChecksOf } from '../workflow/editor/publish-checks.js';
import {
  checkWorkflowFormulas,
  hasSlotFormulas,
} from '../workflow/editor/workflow-formula-checks.js';

/** Опции защитной проверки сохранения экземплярного маршрута проекта (#38 п.15). */
export interface InstanceWorkflowGuardOptions {
  projectId: string;
  baseVersion: number;
  passedStageIds: readonly string[];
  currentStageId: string;
  canManageWorkflows: boolean;
  /** Идентификатор актёра, сохраняющего схему (для защиты чужих/системных `doc.rules`). */
  actorId?: string;
  /** Активные определения атрибутов портала для проверки ссылок и формул слотов. */
  customFieldDefinitions?: readonly CustomFieldDefinition[];
}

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
 * 3. `serverChecksOf`, `checkWorkflowDocument` и `checkWorkflowFormulas`.
 * 4. Неизменяемость `currentStageId` и `passedStageIds`.
 * 5. Защита открытых раундов `press` от правки правил, `press`, цели и архивации.
 * 6. Без `WORKFLOW_MANAGE`: защита переходов/действий со строгими политиками,
 *    целевых стадий с защищёнными входами и чужих/системных `doc.rules`.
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
    defs && hasSlotFormulas(doc)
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
    assertRestrictedEditorRulesPreserved(loaded, meta.rules, doc, opts.actorId);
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
}

/** Признак перехода или действия со строгой политикой (валидаторы, `decider_in` или `press`). */
function hasStrictRules(rules: WorkflowTransitionRules, hasPress: boolean): boolean {
  return (
    hasPress || rules.validators.length > 0 || rules.conditions.some((c) => c.kind === 'decider_in')
  );
}

/** Проверяет, что редактор без `WORKFLOW_MANAGE` не обошёл защищённые переходы, действия и чужие правила. */
function assertRestrictedEditorRulesPreserved(
  loaded: LoadedWorkflow,
  storedRulesRaw: unknown,
  doc: WorkflowDocument,
  actorId?: string,
): void {
  const liveTrById = new Map(loaded.transitions.map((t) => [t.id, t] as const));
  const nextTrById = new Map(doc.transitions.map((t) => [t.id, t] as const));
  const protectedTargets = new Set<string>();

  for (const live of loaded.transitions) {
    if (!hasStrictRules(live.rules, live.press !== null)) continue;
    protectedTargets.add(live.toStageId);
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
    assertValidatorsAndDecidersPreserved(live.rules, next.rules);
    if (live.press !== null && canonicalJson(next.press ?? null) !== canonicalJson(live.press)) {
      throw DomainException.forbidden(
        'Cannot modify collective approval settings without workflow.manage',
      );
    }
  }

  // Запрет обхода через добавление нового перехода или перенаправление обычного в защищённую целевую стадию.
  for (const next of doc.transitions) {
    if (!protectedTargets.has(next.toStageId)) continue;
    const live = liveTrById.get(next.id);
    if (!live || live.toStageId !== next.toStageId) {
      throw DomainException.forbidden(
        'Cannot add or redirect transitions into a protected stage without workflow.manage',
      );
    }
  }

  // Защита действий со строгими политиками (`validators` / `decider_in`).
  const nextActById = new Map((doc.actions ?? []).map((a) => [a.id, a] as const));
  for (const live of loaded.actions) {
    if (!hasStrictRules(live.rules, false)) continue;
    const next = nextActById.get(live.id);
    if (!next || next.stageId !== live.stageId) {
      throw DomainException.forbidden(
        'Cannot remove or move actions with protected gates without workflow.manage',
      );
    }
    assertValidatorsAndDecidersPreserved(live.rules, next.rules);
  }

  // Защита существующих корпоративных/чужих правил `doc.rules` от удаления или изменения.
  const incomingRulesById = new Map((doc.rules ?? []).map((r) => [r.id, r] as const));
  for (const prevRule of parseStoredWorkflowRules(storedRulesRaw)) {
    if (actorId && prevRule.ownerId === actorId) continue;
    const nextRule = incomingRulesById.get(prevRule.id);
    if (!nextRule || canonicalJson(nextRule) !== canonicalJson(prevRule)) {
      throw DomainException.forbidden(
        'Cannot remove or modify system or foreign automation rules without workflow.manage',
      );
    }
  }
}

/** Проверяет, что все существующие валидаторы и ограничения `decider_in` сохранены. */
function assertValidatorsAndDecidersPreserved(
  liveRules: WorkflowTransitionRules,
  nextRules: WorkflowTransitionRules,
): void {
  const nextValidatorKeys = new Set(nextRules.validators.map(validatorKey));
  for (const v of liveRules.validators) {
    if (!nextValidatorKeys.has(validatorKey(v))) {
      throw DomainException.forbidden(
        'Cannot remove existing transition validators without workflow.manage',
      );
    }
  }
  const prevDeciders = liveRules.conditions.filter((c) => c.kind === 'decider_in');
  const nextDeciders = nextRules.conditions.filter((c) => c.kind === 'decider_in');
  if (canonicalJson(prevDeciders) !== canonicalJson(nextDeciders)) {
    throw DomainException.forbidden(
      'Cannot modify transition decider restrictions without workflow.manage',
    );
  }
}

/** Ключ сопоставления валидаторов без поля `override` (которое маскируется при чтении). */
function validatorKey(v: WorkflowTransitionRules['validators'][number]): string {
  const copy = { ...(v as Record<string, unknown>) };
  delete copy.override;
  return canonicalJson(copy);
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
