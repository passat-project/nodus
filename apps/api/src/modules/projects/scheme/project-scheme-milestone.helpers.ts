import { createHash } from 'node:crypto';
import type {
  AuthUser,
  MilestoneWaitingItem,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
  WorkflowTransition,
} from '@nodus/contracts';

import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import {
  combinedTriggerRecordValues,
  expandTransparentIncomingAutoEdges,
  isEdgeSatisfiedByTask,
  latestNonCancelledSchemeTask,
} from './project-scheme-trigger.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { resolveTaskSchemeCardId, type SchemeProjectNodeLike } from './scheme-graph.helpers.js';

/** Дополняет один переход проекта сведениями о вехе и фильтрует невидимые актору задачи (I8). */
export async function decorateTransitionWithMilestone(params: {
  transition: WorkflowTransition;
  evalRes: { autoApply: boolean; waitingAll: MilestoneWaitingItem[] };
  canOverride: boolean;
  user: AuthUser;
  taskRefs: TaskRefReader;
}): Promise<WorkflowTransition> {
  const { transition, evalRes, canOverride, user, taskRefs } = params;
  const taskIds = evalRes.waitingAll.map((w) => w.taskId).filter((id): id is string => id !== null);
  const visibleSet =
    taskIds.length > 0 ? await taskRefs.visibleForMany(taskIds, user) : new Set<string>();
  // Скрытые от актора задачи полностью исключаются из списка (не раскрываем folderId/folderName/cardId, I8).
  const visibleWaiting: MilestoneWaitingItem[] = evalRes.waitingAll.filter(
    (item) => item.taskId === null || visibleSet.has(item.taskId),
  );
  const hiddenCount = evalRes.waitingAll.length - visibleWaiting.length;
  const nextBlocked =
    evalRes.waitingAll.length > 0
      ? [
          ...(transition.blockedBy ?? []),
          {
            kind: 'scheme_milestone' as const,
            title: transition.name,
            count: evalRes.waitingAll.length,
            ...(hiddenCount > 0 ? { hiddenCount } : {}),
          },
        ]
      : transition.blockedBy;
  return {
    ...transition,
    milestoneAutoApply: evalRes.autoApply,
    milestoneWaiting: visibleWaiting,
    ...(nextBlocked && nextBlocked.length > 0 ? { blockedBy: nextBlocked } : {}),
    ...(evalRes.waitingAll.length > 0
      ? {
          canOverride:
            (transition.blockedBy?.length ?? 0) === 0
              ? canOverride
              : transition.canOverride && canOverride,
        }
      : {}),
  };
}

/**
 * Собирает список ожидаемых работ и число активных единиц вехи `incomingEdges` (#38 п.11, п.12, п.17):
 * - разворачивает прозрачные выключенные карточки (`A → B(выключена) → Веха`);
 * - проверяет условие связи `edge.source.condition` на значениях записи;
 * - для `field_changed` опирается на журнал сработавших связей `firedEdgeIds`.
 */
export function collectMilestoneWaitingItems(params: {
  scheme: ProjectSchemeDocument;
  incomingEdges: readonly ProjectSchemeEdge[];
  allNodes: readonly ProjectNodeRow[];
  allTasks: readonly ProjectSchemeTaskRow[];
  projectValues: Readonly<Record<string, unknown>>;
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>;
  nodesById: ReadonlyMap<string, ProjectNodeRow>;
  targetStageOrder: ReadonlyMap<string, number>;
  fieldIdByNumber: ReadonlyMap<number, string>;
  /** Сработавшие пары `${edgeId}:${recordId}` для триггеров `field_changed`. */
  firedEdgeRecordKeys?: ReadonlySet<string>;
}): { activeUnits: number; waitingAll: MilestoneWaitingItem[]; satisfiedSignature: string } {
  const {
    scheme,
    incomingEdges,
    allTasks,
    projectValues,
    nodesByTreeNodeId,
    nodesById,
    targetStageOrder,
    fieldIdByNumber,
    firedEdgeRecordKeys,
  } = params;
  const effectiveEdges = expandTransparentIncomingAutoEdges({
    scheme,
    directEdges: incomingEdges,
    projectValues,
    nodesByTreeNodeId,
    fieldIdByNumber,
  });
  const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));
  const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
  let activeUnits = 0;
  const waitingAll: MilestoneWaitingItem[] = [];
  const satisfiedPairs: string[] = [];

  const isTaskEdgeReady = (edge: ProjectSchemeEdge, latest: ProjectSchemeTaskRow): boolean => {
    const triggerOk =
      edge.source.kind === 'card' && edge.source.trigger === 'field_changed'
        ? Boolean(firedEdgeRecordKeys?.has(`${edge.id}:${latest.id}`))
        : isEdgeSatisfiedByTask(edge, latest, targetStageOrder);
    if (!triggerOk) return false;
    const cond = edge.source.kind === 'card' ? edge.source.condition : undefined;
    if (!cond) return true;
    return evaluateSchemeCondition(
      cond,
      combinedTriggerRecordValues(projectValues, nodesById, latest),
      fieldIdByNumber,
    );
  };

  for (const edge of effectiveEdges) {
    if (edge.source.kind !== 'card') continue;
    const card = cardById.get(edge.source.cardId);
    if (!card) continue;

    if (card.areaId === null) {
      activeUnits += 1;
      const latest = latestNonCancelledSchemeTask(
        allTasks.filter(
          (t) => resolveTaskSchemeCardId(scheme, t, nodesById) === card.id && t.nodeId === null,
        ),
      );
      if (!latest || !isTaskEdgeReady(edge, latest)) {
        waitingAll.push({
          taskId: latest?.id ?? null,
          title: latest?.title ?? card.name,
          stageName: latest?.stageName ?? '—',
          folderId: null,
          folderName: null,
          cardId: card.id,
        });
      } else {
        satisfiedPairs.push(`${edge.id}:project=${latest.id}`);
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
      if (!latest || !isTaskEdgeReady(edge, latest)) {
        waitingAll.push({
          taskId: latest?.id ?? null,
          title: latest?.title ?? card.name,
          stageName: latest?.stageName ?? '—',
          folderId: folder.id,
          folderName: folder.name,
          cardId: card.id,
        });
      } else {
        satisfiedPairs.push(`${edge.id}:${folder.id}=${latest.id}`);
      }
    }
  }
  satisfiedPairs.sort();
  const satisfiedSignature = createHash('sha256')
    .update(satisfiedPairs.join('|'))
    .digest('hex')
    .slice(0, 16);
  return { activeUnits, waitingAll, satisfiedSignature };
}
