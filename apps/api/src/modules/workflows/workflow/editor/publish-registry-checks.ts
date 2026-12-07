import {
  Permission,
  ui,
  type ProcessCategory,
  type WorkflowCondition,
  type WorkflowDocument,
  type WorkflowProblem,
  type WorkflowStep,
  type WorkflowValidator,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';

interface RegistryStepRef {
  kind: 'add_registry_row' | 'update_registry_row' | 'delete_registry_row';
  registryId: string;
  owner: Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;
}

interface RegistryViewRef {
  registryId: string;
  owner: Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;
}

/** Операция реестра, требуемая шагом процесса для проверки прав публикатора. */
const STEP_REGISTRY_ACTION: Record<RegistryStepRef['kind'], 'create' | 'edit' | 'delete'> = {
  add_registry_row: 'create',
  update_registry_row: 'edit',
  delete_registry_row: 'delete',
};

/** Собирает все ссылки на реестры (шаги записи, триггеры правил, выборки `records` в условиях и проверках). */
export function collectWorkflowRegistryRefs(source: {
  transitions: readonly {
    id: string;
    rules: {
      conditions?: readonly WorkflowCondition[];
      validators?: readonly WorkflowValidator[];
      steps?: readonly WorkflowStep[];
    };
  }[];
  actions?: readonly {
    id: string;
    rules: {
      conditions?: readonly WorkflowCondition[];
      validators?: readonly WorkflowValidator[];
      steps?: readonly WorkflowStep[];
    };
  }[];
  rules?: readonly {
    id: string;
    event: { kind: string; registryId?: string };
    conditions?: readonly WorkflowCondition[];
    steps?: readonly WorkflowStep[];
  }[];
}): {
  stepRefs: RegistryStepRef[];
  ruleRefs: { registryId: string; ruleId: string }[];
  viewRefs: RegistryViewRef[];
} {
  const stepRefs: RegistryStepRef[] = [];
  const ruleRefs: { registryId: string; ruleId: string }[] = [];
  const viewRefs: RegistryViewRef[] = [];

  const collectConditions = (
    conditions: readonly WorkflowCondition[] | undefined,
    owner: RegistryStepRef['owner'],
  ): void => {
    for (const cond of conditions ?? []) {
      if (cond.kind === 'records' && cond.query.subject.kind === 'registry_rows') {
        viewRefs.push({ registryId: cond.query.subject.registryId, owner });
      }
    }
  };

  const collectValidators = (
    validators: readonly WorkflowValidator[] | undefined,
    owner: RegistryStepRef['owner'],
  ): void => {
    for (const val of validators ?? []) {
      if (val.kind === 'records' && val.query.subject.kind === 'registry_rows') {
        viewRefs.push({ registryId: val.query.subject.registryId, owner });
      }
    }
  };

  const collectSteps = (
    steps: readonly WorkflowStep[] | undefined,
    owner: RegistryStepRef['owner'],
  ): void => {
    for (const step of steps ?? []) {
      if ('condition' in step && step.condition) {
        collectConditions([step.condition as WorkflowCondition], owner);
      }
      if (step.kind === 'for_each') {
        if (step.target.subject.kind === 'registry_rows') {
          viewRefs.push({ registryId: step.target.subject.registryId, owner });
        }
        collectSteps(step.steps, owner);
      } else if (
        step.kind === 'add_registry_row' ||
        step.kind === 'update_registry_row' ||
        step.kind === 'delete_registry_row'
      ) {
        stepRefs.push({ kind: step.kind, registryId: step.registryId, owner });
      }
    }
  };

  for (const t of source.transitions) {
    const owner = { transitionId: t.id };
    collectConditions(t.rules.conditions, owner);
    collectValidators(t.rules.validators, owner);
    collectSteps(t.rules.steps, owner);
  }
  for (const a of source.actions ?? []) {
    const owner = { actionId: a.id };
    collectConditions(a.rules.conditions, owner);
    collectValidators(a.rules.validators, owner);
    collectSteps(a.rules.steps, owner);
  }
  for (const r of source.rules ?? []) {
    const owner = { ruleId: r.id };
    collectConditions(r.conditions, owner);
    collectSteps(r.steps, owner);
    if (
      (r.event.kind === 'registry_row_created' ||
        r.event.kind === 'registry_row_updated' ||
        r.event.kind === 'registry_row_deleted') &&
      r.event.registryId
    ) {
      ruleRefs.push({ registryId: r.event.registryId, ruleId: r.id });
    }
  }
  return { stepRefs, ruleRefs, viewRefs };
}

/**
 * Проверяет права редактора маршрута проекта без `workflow.manage` на все триггеры,
 * шаги записи и выборки `records` по реестрам (используется при публикации и при
 * копировании типа проекта, #856).
 */
export async function assertProjectEditorRegistryAccess(
  registries: RegistryReader | undefined,
  refs: ReturnType<typeof collectWorkflowRegistryRefs>,
  actor: ProjectActor,
  tx: TransactionClient,
): Promise<void> {
  if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) return;
  if (refs.ruleRefs.length > 0) {
    throw DomainException.forbidden(
      'Registry triggers in project workflows require workflow.manage permission',
    );
  }
  if (!registries) return;
  const checked = new Set<string>();
  const requireAction = async (
    registryId: string,
    action: 'view' | 'create' | 'edit' | 'delete',
  ): Promise<void> => {
    const key = `${registryId}:${action}`;
    if (checked.has(key)) return;
    checked.add(key);
    const allowed =
      typeof registries.canAccessRegistryAction === 'function'
        ? await registries.canAccessRegistryAction(registryId, action, actor, tx)
        : await registries.canViewRegistry(registryId, actor);
    if (!allowed) {
      throw DomainException.forbidden('Missing access to target registry');
    }
  };
  for (const ref of refs.stepRefs) {
    await requireAction(ref.registryId, STEP_REGISTRY_ACTION[ref.kind]);
  }
  for (const ref of refs.viewRefs) {
    await requireAction(ref.registryId, 'view');
  }
}

/**
 * Серверная проверка ссылок на реестры при публикации маршрута (#636, #856):
 * - реестр в шагах `add/update/delete_registry_row`, выборках `records` и правилах
 *   `registry_row_*` должен существовать и быть активным (не архивным);
 * - при публикации маршрута проекта без `workflow.manage` (только `project.setup.manage`):
 *   триггеры `registry_row_*` запрещены (403), а для каждого шага и выборки `records`
 *   требуется право на целевой реестр (иначе 403 без раскрытия закрытого реестра).
 */
export async function checkWorkflowRegistries(
  registries: RegistryReader | undefined,
  document: WorkflowDocument,
  tx: TransactionClient,
  opts?: { category?: ProcessCategory; actor?: ProjectActor },
): Promise<WorkflowProblem[]> {
  if (!registries) return [];

  const refs = collectWorkflowRegistryRefs(document);
  if (opts?.category === 'project' && opts.actor !== undefined) {
    await assertProjectEditorRegistryAccess(registries, refs, opts.actor, tx);
  }

  const allIds = [
    ...new Set([
      ...refs.stepRefs.map((s) => s.registryId),
      ...refs.ruleRefs.map((r) => r.registryId),
      ...refs.viewRefs.map((v) => v.registryId),
    ]),
  ];
  if (allIds.length === 0) return [];

  const loaded = await registries.listRefs(allIds, tx);
  const byId = new Map(loaded.map((ref) => [ref.id, ref]));
  const problems: WorkflowProblem[] = [];

  for (const ref of [...refs.stepRefs, ...refs.viewRefs]) {
    const found = byId.get(ref.registryId);
    if (!found || found.archivedAt !== null) {
      problems.push({
        code: 'step_target_unsupported',
        severity: 'error',
        ...ref.owner,
        detail: ui.registries.publish.registryMissing,
      });
    }
  }

  for (const ref of refs.ruleRefs) {
    const found = byId.get(ref.registryId);
    if (!found || found.archivedAt !== null) {
      problems.push({
        code: 'step_target_unsupported',
        severity: 'error',
        ruleId: ref.ruleId,
        detail: ui.registries.publish.ruleRegistryMissing,
      });
    }
  }

  return problems;
}
