import type { TaskBranch, TaskBranchNode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import type { TaskCreationScope } from './task-creation-scope.service.js';
import { stageDto } from './task-dto.mapper.js';
import type { TasksQueryRepository } from './tasks-query.repository.js';
import type { TasksRepository } from './tasks.repository.js';

/** Потолок подъёма по цепочке родителей при построении ветки задачи. */
const MAX_BRANCH_DEPTH = 50;

/**
 * Собирает дерево ветки задачи от корневого предка (#343):
 * невидимые зрителю узлы маскируются (показывается только номер без названия и стадии).
 */
export async function buildTaskBranch(
  startId: string,
  viewer: Viewer,
  reads: TasksQueryRepository,
  catalog: ProcessCatalogReader,
): Promise<TaskBranch> {
  let rootId = startId;
  for (let guard = 0; guard < MAX_BRANCH_DEPTH; guard++) {
    const parentId = await reads.parentIdOf(rootId);
    if (!parentId) break;
    rootId = parentId;
  }
  const ids = await reads.subtreeIds(rootId);
  const [rows, visible] = await Promise.all([
    reads.branchRows(ids),
    reads.visibleIdsAmong(ids, visibleTasksWhere(viewer, 'all')),
  ]);
  const seen = new Set(visible);
  const stages = new Map(
    (await catalog.stagesByIds([...new Set(rows.map((r) => r.stageId))])).map((s) => [s.id, s]),
  );

  /** Рекурсивный построитель узла ветки с маскировкой скрытых задач. */
  const build = (nodeId: string): TaskBranchNode => {
    const r = rows.find((x) => x.id === nodeId)!;
    const isVisible = seen.has(r.id);
    const stageRow = stages.get(r.stageId);
    const stage = isVisible && stageRow ? stageDto(stageRow) : null;
    return {
      id: r.id,
      number: r.number,
      title: isVisible ? r.title : `ПП-${r.number}`,
      hidden: !isVisible,
      stageName: isVisible ? (stageRow?.name ?? null) : null,
      stageColor: stage?.color ?? null,
      systemState: stage?.systemState ?? null,
      children: rows.filter((c) => c.parentId === r.id).map((c) => build(c.id)),
    };
  };

  return { root: build(rootId) };
}

/**
 * Каскадно проверяет и переносит папку `nodeId` всех живых подзадач дерева
 * при переносе родительской задачи внутри того же проекта (#557, #665):
 * если хоть одна подзадача не разрешена в целевом типе папки — бросает 422
 * и вся транзакция откатывается.
 */
export async function cascadeSubtasksNodeMove(
  tx: TransactionClient,
  repo: Pick<TasksRepository, 'findLiveDescendants' | 'updateNodesBulk'>,
  scope: Pick<TaskCreationScope, 'assertChange'>,
  rootTaskId: string,
  targetProjectId: string | null,
  nextNodeId: string | null,
): Promise<string[]> {
  if (typeof repo.findLiveDescendants !== 'function') return [];
  const descendants = (await repo.findLiveDescendants(tx, rootTaskId)).filter(
    (d) => d.projectId === targetProjectId,
  );
  if (descendants.length === 0) return [];
  for (const child of descendants) {
    await scope.assertChange(
      { typeId: child.typeId, projectId: child.projectId, nodeId: child.nodeId },
      { nodeId: nextNodeId },
    );
  }
  const ids = descendants.map((d) => d.id);
  await repo.updateNodesBulk(tx, ids, nextNodeId);
  return ids;
}
