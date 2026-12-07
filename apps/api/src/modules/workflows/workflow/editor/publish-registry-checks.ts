import {
  Permission,
  ui,
  type ProcessCategory,
  type WorkflowDocument,
  type WorkflowProblem,
  type WorkflowStep,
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

/** Операция реестра, требуемая шагом процесса для проверки прав публикатора. */
const STEP_REGISTRY_ACTION: Record<RegistryStepRef['kind'], 'create' | 'edit' | 'delete'> = {
  add_registry_row: 'create',
  update_registry_row: 'edit',
  delete_registry_row: 'delete',
};

/**
 * Серверная проверка ссылок на реестры при публикации маршрута (#636, #856):
 * - реестр в шагах `add_registry_row` / `update_registry_row` / `delete_registry_row`
 *   и в правилах `registry_row_*` должен существовать и быть активным (не архивным);
 * - при публикации маршрута проекта без `workflow.manage` (только `project.setup.manage`):
 *   триггеры `registry_row_*` запрещены (403), а для каждого шага требуется право на
 *   целевой реестр (иначе 403 без раскрытия существования закрытого реестра).
 */
export async function checkWorkflowRegistries(
  registries: RegistryReader | undefined,
  document: WorkflowDocument,
  tx: TransactionClient,
  opts?: { category?: ProcessCategory; actor?: ProjectActor },
): Promise<WorkflowProblem[]> {
  if (!registries) return [];

  const stepRefs: RegistryStepRef[] = [];
  const ruleRefs: { registryId: string; ruleId: string }[] = [];

  const collectSteps = (steps: readonly WorkflowStep[], owner: RegistryStepRef['owner']): void => {
    for (const step of steps) {
      if (step.kind === 'for_each') {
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

  for (const t of document.transitions) collectSteps(t.rules.steps, { transitionId: t.id });
  for (const a of document.actions ?? []) collectSteps(a.rules.steps, { actionId: a.id });
  for (const r of document.rules ?? []) {
    collectSteps(r.steps, { ruleId: r.id });
    if (
      r.event.kind === 'registry_row_created' ||
      r.event.kind === 'registry_row_updated' ||
      r.event.kind === 'registry_row_deleted'
    ) {
      ruleRefs.push({ registryId: r.event.registryId, ruleId: r.id });
    }
  }

  // Пользователь только с `project.setup.manage` (без `workflow.manage`) не вправе
  // эскалировать права через триггеры/шаги закрытых реестров в маршруте проекта.
  const restrictedProjectEditor =
    opts?.category === 'project' &&
    opts.actor !== undefined &&
    !opts.actor.permissions.includes(Permission.WORKFLOW_MANAGE);
  if (restrictedProjectEditor) {
    if (ruleRefs.length > 0) {
      throw DomainException.forbidden(
        'Registry triggers in project workflows require workflow.manage permission',
      );
    }
    const checked = new Set<string>();
    for (const ref of stepRefs) {
      const action = STEP_REGISTRY_ACTION[ref.kind];
      const key = `${ref.registryId}:${action}`;
      if (checked.has(key)) continue;
      checked.add(key);
      const allowed =
        typeof registries.canAccessRegistryAction === 'function'
          ? await registries.canAccessRegistryAction(ref.registryId, action, opts.actor!, tx)
          : await registries.canViewRegistry(ref.registryId, opts.actor!);
      if (!allowed) {
        throw DomainException.forbidden('Missing access to target registry');
      }
    }
  }

  const allIds = [
    ...new Set([...stepRefs.map((s) => s.registryId), ...ruleRefs.map((r) => r.registryId)]),
  ];
  if (allIds.length === 0) return [];

  const refs = await registries.listRefs(allIds, tx);
  const byId = new Map(refs.map((ref) => [ref.id, ref]));
  const problems: WorkflowProblem[] = [];

  for (const ref of stepRefs) {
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

  for (const ref of ruleRefs) {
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
