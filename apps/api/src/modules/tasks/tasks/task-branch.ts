import type { TaskBranch, TaskBranchNode } from '@nodus/contracts';

import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import { stageDto } from './task-dto.mapper.js';
import type { TasksQueryRepository } from './tasks-query.repository.js';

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
