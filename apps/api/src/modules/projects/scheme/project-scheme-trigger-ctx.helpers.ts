import {
  projectFolderTreeOf,
  projectSchemeOf,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type {
  ProjectSchemeTaskRow,
  TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectWorkflowBridge } from '../../workflows/ports/project-workflow-bridge.port.js';
import type { ProjectNodeRow, ProjectNodesRepository } from '../project-nodes.repository.js';
import type { ProjectRow, ProjectsRepository } from '../projects.repository.js';
import { evaluateJoinAllIncoming } from './project-scheme-trigger.helpers.js';
import { asSchemeRecord } from './project-scheme-engine.helpers.js';
import {
  groupNodesByTreeNodeId,
  resolveScopedTargetFolders,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

/** Загружает карту `sortOrder` стадий задач, упомянутых в исходящих связях схемы. */
export async function loadSchemeStageOrders(
  scheme: ProjectSchemeDocument,
  catalog?: {
    stagesByIds: (
      ids: readonly string[],
      tx?: TransactionClient,
    ) => Promise<{ id: string; sortOrder: number }[]>;
  },
  tx?: TransactionClient,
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
  const stages = await catalog.stagesByIds(ids, tx);
  for (const s of stages) map.set(s.id, s.sortOrder);
  return map;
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
      stagesByIds: (
        ids: readonly string[],
        tx?: TransactionClient,
      ) => Promise<{ id: string; sortOrder: number }[]>;
    };
    customFields?: CustomFieldRegistry;
    featureFlags?: { isEnabled: (flag: string) => Promise<boolean> };
  },
): Promise<LockedTriggerContext | null> {
  if (deps.featureFlags && !(await deps.featureFlags.isEnabled('projects'))) return null;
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
  const stageOrderMap = await loadSchemeStageOrders(scheme, deps.catalog, tx);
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

/** Идемпотентно фиксирует попытку запуска связи схемы в `workflow_rule_runs`. */
export function recordSchemeTriggerRun(
  workflowBridge: ProjectWorkflowBridge,
  tx: TransactionClient,
  workflowId: string,
  ruleId: string,
  ruleName: string,
  record: { kind: 'task' | 'project' | 'node'; id: string },
  eventId: string,
  status: 'succeeded' | 'skipped',
  reason?: string,
): Promise<boolean> {
  if (!workflowBridge.recordSchemeRuleRun) return Promise.resolve(true);
  return workflowBridge.recordSchemeRuleRun(tx, {
    workflowId,
    ruleId,
    ruleName,
    recordKind: record.kind,
    recordId: record.id,
    eventId,
    status,
    reason,
  });
}

/** Возвращает дерево папок и целевые папки карточки схемы с учётом LCA. */
export function resolveTriggerTargetFolders(
  ctx: LockedTriggerContext,
  card: ProjectSchemeCard,
  sourceFolderId: string | null,
): {
  folderTree: ReturnType<typeof projectFolderTreeOf>;
  targetFolders: (ProjectNodeRow | null)[];
} {
  const folderTree = projectFolderTreeOf(ctx.project.folderTreeJson);
  if (card.areaId === null) return { folderTree, targetFolders: [null] };
  const area = ctx.scheme.areas.find((a) => a.id === card.areaId);
  if (!area) return { folderTree, targetFolders: [] };
  const targetFolders = resolveScopedTargetFolders({
    folderTree,
    allNodes: ctx.allNodes,
    sourceFolderId,
    targetTreeNodeId: area.treeNodeId,
  }) as ProjectNodeRow[];
  return { folderTree, targetFolders };
}

/** Фиксирует срабатывание триггера `field_changed` на паре `(edgeId, recordId)` до проверки `joinMode`/вех. */
export async function recordFieldChangedEdgeHit(
  workflowBridge: ProjectWorkflowBridge,
  tx: TransactionClient,
  workflowId: string,
  edge: ProjectSchemeEdge,
  sourceRecord: { kind: 'task' | 'project'; id: string },
): Promise<void> {
  if (edge.source.kind !== 'card' || edge.source.trigger !== 'field_changed') return;
  await recordSchemeTriggerRun(
    workflowBridge,
    tx,
    workflowId,
    `scheme:hit:${edge.id}`,
    edge.id,
    sourceRecord,
    `hit:${edge.id}:${sourceRecord.id}`,
    'succeeded',
  );
}

/** Отбирает активные `auto`-связи схемы по фильтру. */
export function activeAutoEdges(
  scheme: ProjectSchemeDocument,
  predicate: (edge: ProjectSchemeEdge) => boolean,
): ProjectSchemeEdge[] {
  return scheme.edges.filter((e) => e.enabled !== false && e.mode === 'auto' && predicate(e));
}

/** Вычисляет ключи дедупликации (`ruleId/eventKey/stepId/valueKey/dedupeRecord`) и проверяет `joinMode === 'all'`. */
export async function resolveSchemeDispatchKeys(params: {
  tx: TransactionClient;
  workflowBridge: ProjectWorkflowBridge;
  ctx: LockedTriggerContext;
  edge: ProjectSchemeEdge;
  card: ProjectSchemeCard;
  targetFolder: ProjectNodeRow | null;
  folderTree: ReturnType<typeof projectFolderTreeOf>;
  sourceRecord: { kind: 'task' | 'project'; id: string };
}): Promise<{
  ruleId: string;
  eventKey: string;
  stepId: string;
  valueKey: string;
  dedupeRecord: { kind: 'task' | 'project' | 'node'; id: string };
} | null> {
  const { tx, workflowBridge, ctx, edge, card, targetFolder, folderTree, sourceRecord } = params;
  const folderKey = targetFolder?.id ?? 'project';
  const base = {
    ruleId: `scheme:${edge.id}`,
    eventKey: `${edge.id}:${sourceRecord.id}:${folderKey}`,
    stepId: `edge:${edge.id}`,
    valueKey: `${folderKey}:${sourceRecord.id}`,
    dedupeRecord: sourceRecord,
  };
  if (card.joinMode !== 'all') return base;
  const firedRecordKeys = workflowBridge.firedSchemeEdgeRecordKeys
    ? new Set(await workflowBridge.firedSchemeEdgeRecordKeys(ctx.project.workflowId, tx))
    : undefined;
  const join = evaluateJoinAllIncoming({
    scheme: ctx.scheme,
    card,
    targetFolder,
    folderTree,
    allNodes: ctx.allNodes,
    nodesById: ctx.nodesById,
    allTasks: ctx.allTasks,
    stageOrderMap: ctx.stageOrderMap,
    projectValues: ctx.projectValues,
    nodesByTreeNodeId: ctx.nodesByTreeNodeId,
    projectStageId: ctx.project.stageId,
    fieldIdByNumber: ctx.fieldIdByNumber,
    triggerEdgeId: edge.id,
    triggerRecordId: sourceRecord.id,
    firedEdgeRecordKeys: firedRecordKeys,
  });
  if (!join.satisfied) {
    await recordSchemeTriggerRun(
      workflowBridge,
      tx,
      ctx.project.workflowId,
      base.ruleId,
      card.name,
      sourceRecord,
      `skip:${edge.id}:${sourceRecord.id}:${folderKey}`,
      'skipped',
      'join_all_waiting',
    );
    return null;
  }
  // Для `joinMode: 'all'` с несколькими входами дедуп ведётся по целевой папке/проекту,
  // иначе уникальный индекс `(ruleId, recordId, eventId)` пропустит дубль от каждого предшественника.
  const joinTargetRecord: { kind: 'project' | 'node'; id: string } = targetFolder
    ? { kind: 'node', id: targetFolder.id }
    : { kind: 'project', id: ctx.project.id };
  return join.incomingCount > 1 || join.sourceUnits > 1
    ? {
        ruleId: `scheme:card:${card.id}`,
        eventKey: `join:${card.id}:${folderKey}:${join.sourcePairsKey}`,
        stepId: 'join:all',
        valueKey: `${folderKey}:${join.sourcePairsKey}`,
        dedupeRecord: joinTargetRecord,
      }
    : base;
}
