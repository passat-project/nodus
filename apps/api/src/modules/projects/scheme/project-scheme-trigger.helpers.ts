import {
  isFinalState,
  projectSchemeOf,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
  type projectFolderTreeOf,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type {
  ProjectSchemeTaskRow,
  TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow, ProjectNodesRepository } from '../project-nodes.repository.js';
import type { ProjectRow, ProjectsRepository } from '../projects.repository.js';
import { asSchemeRecord } from './project-scheme-engine.helpers.js';
import {
  groupNodesByTreeNodeId,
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

/** Итог проверки режима `joinMode === 'all'`: статус и детерминированный ключ всех источников. */
export interface JoinAllEvaluation {
  satisfied: boolean;
  /** Сколько активных входящих авто-связей у карточки. */
  incomingCount: number;
  /** Детерминированная строка `edgeId=sourceId` (отсортирована), гарантирующая отсутствие дублей. */
  sourcePairsKey: string;
}

/**
 * Проверяет выполнение всех активных входящих связей карточки (режим `joinMode === 'all'`, #38 п.9)
 * и строит единый детерминированный ключ набора удовлетворивших источников для дедупликации.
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
}): JoinAllEvaluation {
  const incoming = params.scheme.edges.filter(
    (e) =>
      e.enabled !== false &&
      e.mode === 'auto' &&
      e.target.kind === 'card' &&
      e.target.cardId === params.card.id,
  );
  if (incoming.length <= 1) {
    return { satisfied: true, incomingCount: incoming.length, sourcePairsKey: '' };
  }

  const pairs: string[] = [];
  for (const edge of incoming) {
    if (edge.source.kind === 'project_stage') {
      if (params.projectStageId !== edge.source.stageId) {
        return { satisfied: false, incomingCount: incoming.length, sourcePairsKey: '' };
      }
      pairs.push(`${edge.id}=stage:${edge.source.stageId}`);
      continue;
    }
    if (edge.source.kind !== 'card') continue;
    const srcCardId = edge.source.cardId;
    const srcCard = params.scheme.cards.find((c) => c.id === srcCardId);
    if (
      !srcCard ||
      !isSchemeCardActive(
        params.scheme,
        srcCard,
        params.projectValues,
        params.nodesByTreeNodeId,
        params.fieldIdByNumber,
      )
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
      const satisfiedTask = [...matchingTasks]
        .reverse()
        .find((t) => isEdgeSatisfiedByTask(edge, t, params.stageOrderMap));
      if (!satisfiedTask) {
        return { satisfied: false, incomingCount: incoming.length, sourcePairsKey: '' };
      }
      pairs.push(`${edge.id}:${srcFolder?.id ?? 'project'}=${satisfiedTask.id}`);
    }
  }
  pairs.sort();
  return { satisfied: true, incomingCount: incoming.length, sourcePairsKey: pairs.join('|') };
}

/** Загружает карту `sortOrder` стадий задач, упомянутых в исходящих связях схемы. */
export async function loadSchemeStageOrders(
  scheme: ProjectSchemeDocument,
  catalog?: {
    stagesByIds: (ids: readonly string[]) => Promise<{ id: string; sortOrder: number }[]>;
  },
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!catalog) return map;
  const ids = [
    ...new Set(
      scheme.edges
        .map((e) => (e.source.kind === 'card' ? e.source.stageId : undefined))
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (ids.length === 0) return map;
  const stages = await catalog.stagesByIds(ids);
  for (const s of stages) map.set(s.id, s.sortOrder);
  return map;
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

/** Предзагруженный и заблокированный `FOR UPDATE` контекст обработки триггеров схемы. */
export interface LockedTriggerContext {
  project: ProjectRow;
  scheme: ProjectSchemeDocument;
  allNodes: ProjectNodeRow[];
  allTasks: ProjectSchemeTaskRow[];
  nodesById: Map<string, ProjectNodeRow>;
  nodesByTreeNodeId: Map<string, SchemeProjectNodeLike[]>;
  projectValues: Record<string, unknown>;
  stageOrderMap: Map<string, number>;
  fieldIdByNumber: Map<number, string>;
}

/** Блокирует проект `FOR UPDATE` и загружает рабочий контекст схемы для обработки события. */
export async function loadLockedTriggerContext(
  tx: TransactionClient,
  projectId: string,
  deps: {
    projects: ProjectsRepository;
    nodes: ProjectNodesRepository;
    taskOrigins: TaskOriginReader;
    catalog?: {
      stagesByIds: (ids: readonly string[]) => Promise<{ id: string; sortOrder: number }[]>;
    };
    customFields?: CustomFieldRegistry;
  },
): Promise<LockedTriggerContext | null> {
  if (typeof deps.projects.lockForUpdate === 'function') {
    await deps.projects.lockForUpdate(tx, projectId);
  }
  const project = await deps.projects.findById(projectId, tx);
  if (!project || project.archivedAt !== null) return null;
  const scheme = projectSchemeOf(project.schemeJson);
  if (scheme.edges.length === 0 && scheme.milestones.length === 0) return null;
  const [allNodes, allTasks, defs] = await Promise.all([
    deps.nodes.listByProject(project.id, tx),
    deps.taskOrigins.projectSchemeTasks?.(project.id, tx) ?? Promise.resolve([]),
    deps.customFields ? deps.customFields.definitions({}, tx) : Promise.resolve([]),
  ]);
  const stageOrderMap = await loadSchemeStageOrders(scheme, deps.catalog);
  return {
    project,
    scheme,
    allNodes,
    allTasks,
    nodesById: new Map(allNodes.map((n) => [n.id, n] as const)),
    nodesByTreeNodeId: groupNodesByTreeNodeId(allNodes),
    projectValues: asSchemeRecord(project.customFields),
    stageOrderMap,
    fieldIdByNumber: new Map(defs.map((d) => [d.number, d.id] as const)),
  };
}

/** Объединяет значения полей проекта, папки и задачи для оценки условий связи. */
export function combinedTriggerRecordValues(
  projectValues: Record<string, unknown>,
  nodesById: ReadonlyMap<string, ProjectNodeRow>,
  task: ProjectSchemeTaskRow,
): Record<string, unknown> {
  const folderFields = task.nodeId ? nodesById.get(task.nodeId)?.customFields : null;
  return {
    ...projectValues,
    ...(folderFields !== null && typeof folderFields === 'object' && !Array.isArray(folderFields)
      ? (folderFields as Record<string, unknown>)
      : {}),
    ...task.customFields,
  };
}
