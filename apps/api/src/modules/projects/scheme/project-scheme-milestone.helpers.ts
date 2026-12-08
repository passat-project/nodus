import type {
  MilestoneWaitingItem,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
} from '@nodus/contracts';

import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import {
  isEdgeSatisfiedByTask,
  latestNonCancelledSchemeTask,
} from './project-scheme-trigger.helpers.js';
import {
  isSchemeCardActive,
  resolveTaskSchemeCardId,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

/**
 * Собирает список ожидаемых работ и число активных единиц вехи `incomingEdges` (#38 п.12, п.17).
 * Вынесено из `project-scheme-trigger.helpers.ts` для соблюдения I5 (≤ 300 строк).
 */
export function collectMilestoneWaitingItems(params: {
  scheme: ProjectSchemeDocument;
  incomingEdges: readonly ProjectSchemeEdge[];
  allNodes: readonly ProjectNodeRow[];
  allTasks: readonly ProjectSchemeTaskRow[];
  projectValues: Readonly<Record<string, unknown>>;
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>;
  nodesById: ReadonlyMap<string, SchemeProjectNodeLike>;
  targetStageOrder: ReadonlyMap<string, number>;
  fieldIdByNumber: ReadonlyMap<number, string>;
}): { activeUnits: number; waitingAll: MilestoneWaitingItem[] } {
  const {
    scheme,
    incomingEdges,
    allTasks,
    projectValues,
    nodesByTreeNodeId,
    nodesById,
    targetStageOrder,
    fieldIdByNumber,
  } = params;
  const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));
  const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
  let activeUnits = 0;
  const waitingAll: MilestoneWaitingItem[] = [];

  for (const edge of incomingEdges) {
    if (edge.source.kind !== 'card') continue;
    const card = cardById.get(edge.source.cardId);
    if (
      !card ||
      !isSchemeCardActive(scheme, card, projectValues, nodesByTreeNodeId, fieldIdByNumber)
    ) {
      continue;
    }

    if (card.areaId === null) {
      activeUnits += 1;
      const latest = latestNonCancelledSchemeTask(
        allTasks.filter(
          (t) => resolveTaskSchemeCardId(scheme, t, nodesById) === card.id && t.nodeId === null,
        ),
      );
      if (!latest || !isEdgeSatisfiedByTask(edge, latest, targetStageOrder)) {
        waitingAll.push({
          taskId: latest?.id ?? null,
          title: latest?.title ?? card.name,
          stageName: latest?.stageName ?? '—',
          folderId: null,
          folderName: null,
          cardId: card.id,
        });
      }
      continue;
    }

    const area = areaById.get(card.areaId);
    if (!area) continue;
    for (const folder of nodesByTreeNodeId.get(area.treeNodeId) ?? []) {
      activeUnits += 1;
      const latest = latestNonCancelledSchemeTask(
        allTasks.filter(
          (t) =>
            resolveTaskSchemeCardId(scheme, t, nodesById) === card.id && t.nodeId === folder.id,
        ),
      );
      if (!latest || !isEdgeSatisfiedByTask(edge, latest, targetStageOrder)) {
        waitingAll.push({
          taskId: latest?.id ?? null,
          title: latest?.title ?? card.name,
          stageName: latest?.stageName ?? '—',
          folderId: folder.id,
          folderName: folder.name,
          cardId: card.id,
        });
      }
    }
  }
  return { activeUnits, waitingAll };
}
