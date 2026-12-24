import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import type { ProjectNodesRepository } from '../project-nodes.repository.js';
import { PROJECT_FORMULA_HOST_BATCH } from './project-formula-registry.helpers.js';

/** Пересчитывает зависимые ячейки проектов и папок пачками по `PROJECT_FORMULA_HOST_BATCH`. */
export async function recalcRegistryFormulaRefs(
  txRunner: TransactionRunner,
  formulas: ProjectFormulaRecalcService,
  nodes: ProjectNodesRepository,
  refs: readonly { hostKind: string; hostId: string }[],
  actorId: string | null,
): Promise<void> {
  const projects = [
    ...new Set(refs.filter((c) => c.hostKind === 'project').map((c) => c.hostId)),
  ].sort();
  const nodeIds = [
    ...new Set(refs.filter((c) => c.hostKind === 'node').map((c) => c.hostId)),
  ].sort();
  if (projects.length === 0 && nodeIds.length === 0) return;

  for (let i = 0; i < projects.length; i += PROJECT_FORMULA_HOST_BATCH) {
    const batch = projects.slice(i, i + PROJECT_FORMULA_HOST_BATCH);
    await txRunner.run(async (tx) => {
      for (const projectId of batch) {
        await formulas.recalcProjectCells(tx, actorId, projectId, [], 1);
      }
    });
  }

  for (let i = 0; i < nodeIds.length; i += PROJECT_FORMULA_HOST_BATCH) {
    const batch = nodeIds.slice(i, i + PROJECT_FORMULA_HOST_BATCH);
    await txRunner.run(async (tx) => {
      const rows = await nodes.listByIds(batch, tx);
      const byProject = new Map<string, string[]>();
      for (const row of rows) {
        const list = byProject.get(row.projectId) ?? [];
        list.push(row.id);
        byProject.set(row.projectId, list);
      }
      const ordered = [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b));
      for (const [projectId, ids] of ordered) {
        await formulas.recalcNodes(tx, actorId, projectId, ids, 1);
      }
    });
  }
}
