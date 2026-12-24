import {
  isFinalState,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
  type projectFolderTreeOf,
} from '@nodus/contracts';

import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import { combinedTriggerRecordValues } from './project-scheme-trigger-ctx.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import {
  isSchemeCardActive,
  resolveScopedTargetFolders,
  resolveTaskSchemeCardId,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

export {
  combinedTriggerRecordValues,
  loadLockedTriggerContext,
  loadSchemeStageOrders,
  type LockedTriggerContext,
} from './project-scheme-trigger-ctx.helpers.js';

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

/** Итог проверки режима `joinMode === 'all'`: статус и детерминированный ключ всех источников. */
export interface JoinAllEvaluation {
  satisfied: boolean;
  /** Сколько активных входящих авто-связей у карточки. */
  incomingCount: number;
  /** Сколько всего единиц-источников `(связь × папка)` проверялось (для N>1 папок на 1 стрелке). */
  sourceUnits: number;
  /** Детерминированная строка `edgeId=sourceId` (отсортирована), гарантирующая отсутствие дублей. */
  sourcePairsKey: string;
}

/**
 * Разворачивает входящие авто-связи с обратной прозрачностью выключенных карточек (#38 п.11):
 * в цепочке `D → B (выключена) → C / Веха` вместо неактивной карточки `B` подставляются её
 * собственные входящие активные авто-связи (с защитой от циклов через `visited`).
 */
export function expandTransparentIncomingAutoEdges(params: {
  scheme: ProjectSchemeDocument;
  directEdges: readonly ProjectSchemeEdge[];
  projectValues: Readonly<Record<string, unknown>>;
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>;
  fieldIdByNumber?: ReadonlyMap<number, string>;
}): ProjectSchemeEdge[] {
  const cardById = new Map(params.scheme.cards.map((c) => [c.id, c] as const));
  const result: ProjectSchemeEdge[] = [];
  const seenEdgeIds = new Set<string>();
  const visitedCards = new Set<string>();

  const visit = (edges: readonly ProjectSchemeEdge[]): void => {
    for (const edge of edges) {
      if (edge.enabled === false || edge.mode !== 'auto') continue;
      if (edge.source.kind !== 'card') {
        if (!seenEdgeIds.has(edge.id)) {
          seenEdgeIds.add(edge.id);
          result.push(edge);
        }
        continue;
      }
      const srcCard = cardById.get(edge.source.cardId);
      if (!srcCard) continue;
      const active = isSchemeCardActive(
        params.scheme,
        srcCard,
        params.projectValues,
        params.nodesByTreeNodeId,
        params.fieldIdByNumber,
      );
      if (active) {
        if (!seenEdgeIds.has(edge.id)) {
          seenEdgeIds.add(edge.id);
          result.push(edge);
        }
        continue;
      }
      if (visitedCards.has(srcCard.id)) continue;
      visitedCards.add(srcCard.id);
      const upstream = params.scheme.edges.filter(
        (e) =>
          e.enabled !== false &&
          e.mode === 'auto' &&
          e.target.kind === 'card' &&
          e.target.cardId === srcCard.id,
      );
      visit(upstream);
    }
  };
  visit(params.directEdges);
  return result;
}

/**
 * Проверяет выполнение всех активных входящих связей карточки (режим `joinMode === 'all'`, #38 п.9, п.11):
 * - разворачивает прозрачные выключенные карточки (`D → B(off) → C`);
 * - проверяет условие связи `edge.source.condition` и триггер `field_changed`;
 * - строит единый детерминированный ключ набора удовлетворивших источников для дедупликации.
 */
export function evaluateJoinAllIncoming(params: {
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
  fieldIdByNumber?: ReadonlyMap<number, string>;
  /** Идентификатор текущей сработавшей связи (для `trigger === 'field_changed'`). */
  triggerEdgeId?: string;
  /** Идентификатор записи-источника текущего события (для `trigger === 'field_changed'`). */
  triggerRecordId?: string;
  /** Ранее сработавшие пары `${edgeId}:${recordId}` триггеров `field_changed`. */
  firedEdgeRecordKeys?: ReadonlySet<string>;
}): JoinAllEvaluation {
  const directIncoming = params.scheme.edges.filter(
    (e) =>
      e.enabled !== false &&
      e.mode === 'auto' &&
      e.target.kind === 'card' &&
      e.target.cardId === params.card.id,
  );
  const incoming = expandTransparentIncomingAutoEdges({
    scheme: params.scheme,
    directEdges: directIncoming,
    projectValues: params.projectValues,
    nodesByTreeNodeId: params.nodesByTreeNodeId,
    fieldIdByNumber: params.fieldIdByNumber,
  });
  if (incoming.length === 0) {
    return { satisfied: true, incomingCount: 0, sourceUnits: 0, sourcePairsKey: '' };
  }

  const pairs: string[] = [];
  let sourceUnits = 0;
  for (const edge of incoming) {
    if (edge.source.kind === 'project_stage') {
      sourceUnits += 1;
      if (params.projectStageId !== edge.source.stageId) {
        return {
          satisfied: false,
          incomingCount: incoming.length,
          sourceUnits,
          sourcePairsKey: '',
        };
      }
      pairs.push(`${edge.id}=stage:${edge.source.stageId}`);
      continue;
    }
    if (edge.source.kind !== 'card') continue;
    const srcCardId = edge.source.cardId;
    const srcCard = params.scheme.cards.find((c) => c.id === srcCardId);
    if (!srcCard) continue;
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
      sourceUnits += 1;
      const matchingTasks = params.allTasks.filter(
        (t) =>
          resolveTaskSchemeCardId(params.scheme, t, params.nodesById) === srcCard.id &&
          t.nodeId === (srcFolder?.id ?? null) &&
          t.outcome !== 'cancelled' &&
          t.outcome !== 'rejected',
      );
      // Оцениваем строго последнюю не-отменённую задачу карточки (паритет с вехами):
      // если после старой завершённой задачи появилась новая активная, join обязан ждать её.
      const latestTask = latestNonCancelledSchemeTask(matchingTasks);
      const satisfiedTask =
        latestTask &&
        (() => {
          const triggerOk =
            edge.source.kind === 'card' && edge.source.trigger === 'field_changed'
              ? (edge.id === params.triggerEdgeId && latestTask.id === params.triggerRecordId) ||
                Boolean(params.firedEdgeRecordKeys?.has(`${edge.id}:${latestTask.id}`))
              : isEdgeSatisfiedByTask(edge, latestTask, params.stageOrderMap);
          if (!triggerOk) return false;
          const cond = edge.source.kind === 'card' ? edge.source.condition : undefined;
          if (!cond) return true;
          return evaluateSchemeCondition(
            cond,
            combinedTriggerRecordValues(params.projectValues, params.nodesById, latestTask),
            params.fieldIdByNumber,
          );
        })()
          ? latestTask
          : null;
      if (!satisfiedTask) {
        return {
          satisfied: false,
          incomingCount: incoming.length,
          sourceUnits,
          sourcePairsKey: '',
        };
      }
      pairs.push(`${edge.id}:${srcFolder?.id ?? 'project'}=${satisfiedTask.id}`);
    }
  }
  pairs.sort();
  return {
    satisfied: true,
    incomingCount: incoming.length,
    sourceUnits,
    sourcePairsKey: pairs.join('|'),
  };
}

/** Группирует задачи по `nodeId` и возвращает последнюю не отменённую задачу для каждой папки. */
export function latestTasksByFolder(
  tasks: readonly ProjectSchemeTaskRow[],
): ProjectSchemeTaskRow[] {
  const byFolder = new Map<string | null, ProjectSchemeTaskRow[]>();
  for (const t of tasks) {
    const list = byFolder.get(t.nodeId) ?? [];
    list.push(t);
    byFolder.set(t.nodeId, list);
  }
  const latestList: ProjectSchemeTaskRow[] = [];
  for (const group of byFolder.values()) {
    const latest = latestNonCancelledSchemeTask(group);
    if (latest) latestList.push(latest);
  }
  return latestList;
}
