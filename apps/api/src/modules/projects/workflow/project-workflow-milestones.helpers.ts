import { AsyncLocalStorage } from 'node:async_hooks';
import { projectSchemeOf } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectRow } from '../projects.repository.js';

/** Минимальный контракт оценщика вех для расчёта созревших ручных кнопок. */
export interface ReadyMilestoneEvaluator {
  evaluateMilestone(
    tx: TransactionClient,
    project: ProjectRow,
    transitionId: string,
  ): Promise<{ ready: boolean } | null>;
  evaluateMilestonesBatch?(
    tx: TransactionClient,
    project: ProjectRow,
    transitionIds: readonly string[],
  ): Promise<Map<string, { ready: boolean }>>;
}

/** Скоуп-кэш созревших ручных вех на время одного пересчёта держателей проекта. */
const readyMilestonesStorage = new AsyncLocalStorage<Map<string, Set<string>>>();

/** Выполняет функцию с краткоживущим кэшем созревших ручных вех (снимает двойной расчёт в `recompute`). */
export function runWithReadyMilestonesCache<T>(fn: () => Promise<T>): Promise<T> {
  return readyMilestonesStorage.run(new Map(), fn);
}

/** Возвращает закэшированное множество созревших ручных вех проекта в текущем скоупе, если оно уже посчитано. */
export function getCachedReadyManualMilestoneIds(projectId: string): Set<string> | undefined {
  return readyMilestonesStorage.getStore()?.get(projectId);
}

/**
 * Вычисляет множество `transitionId` созревших ручных вех схемы проекта (#1416):
 * к переходу сведены связи задач, веха НЕ `autoApply`, и все входящие задачи завершены
 * (`evalRes.ready === true`). При наличии `evaluateMilestonesBatch` читает контекст проекта один раз.
 */
export async function resolveReadyManualMilestoneIds(
  tx: TransactionClient,
  project: ProjectRow,
  milestones?: ReadyMilestoneEvaluator,
): Promise<Set<string>> {
  const cached = readyMilestonesStorage.getStore()?.get(project.id);
  if (cached) return cached;

  const readyIds = new Set<string>();
  if (!milestones) {
    readyMilestonesStorage.getStore()?.set(project.id, readyIds);
    return readyIds;
  }
  const scheme = projectSchemeOf(project.schemeJson);
  const autoIds = new Set(scheme.milestones.filter((m) => m.autoApply).map((m) => m.transitionId));
  const candidateIds: string[] = [];
  const seen = new Set<string>();
  for (const edge of scheme.edges) {
    if (
      edge.enabled !== false &&
      edge.target.kind === 'project_transition' &&
      !autoIds.has(edge.target.transitionId) &&
      !seen.has(edge.target.transitionId)
    ) {
      seen.add(edge.target.transitionId);
      candidateIds.push(edge.target.transitionId);
    }
  }
  if (candidateIds.length > 0) {
    if (typeof milestones.evaluateMilestonesBatch === 'function') {
      const evaluated = await milestones.evaluateMilestonesBatch(tx, project, candidateIds);
      for (const [transitionId, res] of evaluated) {
        if (res.ready) readyIds.add(transitionId);
      }
    } else {
      for (const transitionId of candidateIds) {
        const evalRes = await milestones.evaluateMilestone(tx, project, transitionId);
        if (evalRes?.ready) readyIds.add(transitionId);
      }
    }
  }
  readyMilestonesStorage.getStore()?.set(project.id, readyIds);
  return readyIds;
}
