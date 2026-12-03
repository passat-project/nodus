import type { WorkflowDocument, WorkflowProblem, WorkflowStep } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';

interface RegistryStepRef {
  kind: 'add_registry_row' | 'update_registry_row';
  registryId: string;
  owner: Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;
}

/**
 * Серверная проверка ссылок на реестры при публикации маршрута (#636):
 * - реестр в шагах `add_registry_row` / `update_registry_row` и правиле `registry_row_created`
 *   должен существовать и быть активным (не архивным);
 * - шаг `update_registry_row` запрещён для реестров в режиме «только добавление» (`appendOnly`).
 */
export async function checkWorkflowRegistries(
  registries: RegistryReader | undefined,
  document: WorkflowDocument,
  tx: TransactionClient,
): Promise<WorkflowProblem[]> {
  if (!registries) return [];

  const stepRefs: RegistryStepRef[] = [];
  const ruleRefs: { registryId: string; ruleId: string }[] = [];

  const collectSteps = (steps: readonly WorkflowStep[], owner: RegistryStepRef['owner']): void => {
    for (const step of steps) {
      if (step.kind === 'for_each') {
        collectSteps(step.steps, owner);
      } else if (step.kind === 'add_registry_row' || step.kind === 'update_registry_row') {
        stepRefs.push({ kind: step.kind, registryId: step.registryId, owner });
      }
    }
  };

  for (const t of document.transitions) collectSteps(t.rules.steps, { transitionId: t.id });
  for (const a of document.actions ?? []) collectSteps(a.rules.steps, { actionId: a.id });
  for (const r of document.rules ?? []) {
    collectSteps(r.steps, { ruleId: r.id });
    if (r.event.kind === 'registry_row_created') {
      ruleRefs.push({ registryId: r.event.registryId, ruleId: r.id });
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
        detail: 'Реестр не найден или архивирован',
      });
      continue;
    }
    if (ref.kind === 'update_registry_row' && found.appendOnly) {
      problems.push({
        code: 'step_target_unsupported',
        severity: 'error',
        ...ref.owner,
        detail: `Реестр «${found.name}» работает в режиме «только добавление» — строки нельзя изменять`,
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
        detail: 'Реестр события не найден или архивирован',
      });
    }
  }

  return problems;
}
