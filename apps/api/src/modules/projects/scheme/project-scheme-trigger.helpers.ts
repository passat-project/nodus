import {
  isFinalState,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
  type projectFolderTreeOf,
} from '@nodus/contracts';

import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import {
  isSchemeCardActive,
  resolveScopedTargetFolders,
  resolveTaskSchemeCardId,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

/** Последняя не отменённая и не отклонённая задача карточки (#38 «Правила»). */
export function latestNonCancelledSchemeTask(
  tasks: readonly ProjectSchemeTaskRow[],
): ProjectSchemeTaskRow | null {
  for (let i = tasks.length - 1; i >= 0; i -= 1) {
    const t = tasks[i]!;
    if (t.outcome === 'cancelled' || t.outcome === 'rejected') continue;
    return t;
  }
  return null;
}

/** Проверяет, удовлетворяет ли задача условию исходящей связи карточки. */
export function isEdgeSatisfiedByTask(
  edge: ProjectSchemeEdge,
  task: ProjectSchemeTaskRow,
  targetStageOrder: ReadonlyMap<string, number>,
): boolean {
  if (edge.source.kind !== 'card') return false;
  if (task.outcome === 'cancelled' || task.outcome === 'rejected') return false;
  switch (edge.source.trigger) {
    case 'completed':
      return isFinalState(task.systemState as Parameters<typeof isFinalState>[0]);
    case 'stage_reached':
      return Boolean(edge.source.stageId && task.stageId === edge.source.stageId);
    case 'stage_at_least': {
      if (!edge.source.stageId) return false;
      const requiredOrder = targetStageOrder.get(edge.source.stageId);
      if (requiredOrder === undefined) return task.stageId === edge.source.stageId;
      return task.stageSortOrder >= requiredOrder;
    }
    default:
      return false;
  }
}

/** Проверяет выполнение всех активных входящих связей карточки (режим `joinMode === 'all'`, #38 п.9). */
export function areAllIncomingSatisfied(params: {
  scheme: ProjectSchemeDocument;
  card: ProjectSchemeCard;
  targetFolder: ProjectNodeRow | null;
  folderTree: ReturnType<typeof projectFolderTreeOf>;
  allNodes: readonly ProjectNodeRow[];
  nodesById: ReadonlyMap<string, ProjectNodeRow>;
  allTasks: readonly ProjectSchemeTaskRow[];
  stageOrderMap: ReadonlyMap<string, number>;
  projectValues: Readonly<Record<string, unknown>>;
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>;
  projectStageId: string;
}): boolean {
  const incoming = params.scheme.edges.filter(
    (e) =>
      e.enabled !== false &&
      e.mode === 'auto' &&
      e.target.kind === 'card' &&
      e.target.cardId === params.card.id,
  );
  if (incoming.length <= 1) return true;

  for (const edge of incoming) {
    if (edge.source.kind === 'project_stage') {
      if (params.projectStageId !== edge.source.stageId) return false;
      continue;
    }
    if (edge.source.kind !== 'card') continue;
    const srcCardId = edge.source.cardId;
    const srcCard = params.scheme.cards.find((c) => c.id === srcCardId);
    if (
      !srcCard ||
      !isSchemeCardActive(params.scheme, srcCard, params.projectValues, params.nodesByTreeNodeId)
    ) {
      // Выключенная входящая карточка не держит `joinMode: 'all'`.
      continue;
    }
    const srcArea = srcCard.areaId
      ? params.scheme.areas.find((a) => a.id === srcCard.areaId)
      : null;
    const scopedSrcFolders =
      srcCard.areaId === null
        ? [null]
        : srcArea
          ? resolveScopedTargetFolders({
              folderTree: params.folderTree,
              allNodes: params.allNodes,
              sourceFolderId: params.targetFolder?.id ?? null,
              targetTreeNodeId: srcArea.treeNodeId,
            })
          : [];
    for (const srcFolder of scopedSrcFolders) {
      const matchingTasks = params.allTasks.filter(
        (t) =>
          resolveTaskSchemeCardId(params.scheme, t, params.nodesById) === srcCard.id &&
          t.nodeId === (srcFolder?.id ?? null) &&
          t.outcome !== 'cancelled' &&
          t.outcome !== 'rejected',
      );
      const satisfied = matchingTasks.some((t) =>
        isEdgeSatisfiedByTask(edge, t, params.stageOrderMap),
      );
      if (!satisfied) return false;
    }
  }
  return true;
}
