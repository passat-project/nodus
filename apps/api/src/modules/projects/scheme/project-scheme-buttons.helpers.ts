import {
  isFinalState,
  projectFolderTreeOf,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
  type StepInputDescriptor,
  type StepPickOption,
} from '@nodus/contracts';

import type { SchemeButtonTrigger } from '../../../core/ports/project-scheme-buttons.port.js';
import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { resolveScopedTargetFolders, type SchemeProjectNodeLike } from './scheme-graph.helpers.js';

/** Префикс `stepId` в `StepInputDescriptor` для связей «по кнопке» схемы проекта (#38 п.8). */
export const SCHEME_EDGE_STEP_PREFIX = 'scheme_edge:';

/** Предзагруженный контекст нажатой кнопки для обработки связей `mode='by_button'`. */
export interface SchemeButtonContext {
  project: ProjectRow;
  scheme: ProjectSchemeDocument;
  allNodes: readonly ProjectNodeRow[];
  allTasks: readonly ProjectSchemeTaskRow[];
  nodesById: ReadonlyMap<string, ProjectNodeRow>;
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>;
  projectValues: Record<string, unknown>;
  sourceFolder: ProjectNodeRow | null;
  sourceTask: ProjectSchemeTaskRow | null;
  matchingEdges: readonly ProjectSchemeEdge[];
}

/** Отбирает связи `mode='by_button'`, подходящие под нажатую кнопку проекта/папки/задачи. */
export function filterMatchingButtonEdges(params: {
  buttonEdges: readonly ProjectSchemeEdge[];
  trigger: SchemeButtonTrigger;
  sourceCardId: string | null;
  sourceAreaIds: ReadonlySet<string>;
  projectValues: Record<string, unknown>;
  sourceTask: ProjectSchemeTaskRow | null;
}): ProjectSchemeEdge[] {
  const { buttonEdges, trigger, sourceCardId, sourceAreaIds, projectValues, sourceTask } = params;
  return buttonEdges.filter((edge) => {
    switch (trigger.kind) {
      case 'project_transition':
        return (
          edge.source.kind === 'project_transition' &&
          edge.source.transitionId === trigger.transitionId
        );
      case 'project_action':
        return edge.source.kind === 'project_action' && edge.source.actionId === trigger.actionId;
      case 'folder_action':
        return (
          edge.source.kind === 'folder_action' &&
          edge.source.actionId === trigger.actionId &&
          sourceAreaIds.has(edge.source.areaId)
        );
      case 'task_transition':
        return (
          edge.source.kind === 'card' &&
          edge.source.cardId === sourceCardId &&
          edge.source.trigger === 'button' &&
          edge.source.transitionId === trigger.transitionId &&
          evaluateSchemeCondition(edge.source.condition, {
            ...projectValues,
            ...(sourceTask?.customFields ?? {}),
          })
        );
      case 'task_action':
        return (
          edge.source.kind === 'card' &&
          edge.source.cardId === sourceCardId &&
          edge.source.trigger === 'action' &&
          edge.source.actionId === trigger.actionId &&
          evaluateSchemeCondition(edge.source.condition, {
            ...projectValues,
            ...(sourceTask?.customFields ?? {}),
          })
        );
    }
  });
}

/** Приводит произвольный JSONB к плоскому объекту. */
export function asJsonRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** Собирает `StepInputDescriptor` для связи «по кнопке» схемы проекта (#38 п.8). */
export function buildSchemeEdgeStepDescriptor(params: {
  stepId: string;
  card: ProjectSchemeCard;
  projectId: string;
  picks: StepPickOption[] | null;
  defaultAssignee: { id: string; name: string } | null;
}): StepInputDescriptor {
  const { stepId, card, projectId, picks, defaultAssignee } = params;
  const assignee =
    picks !== null
      ? card.quantity.kind === 'per_pick' && card.quantity.assignToPicked
        ? 'editable'
        : null
      : card.assignee.kind === 'ask' || !defaultAssignee
        ? 'required'
        : 'editable';
  return {
    stepId,
    templateName: card.name,
    picks,
    assignee,
    defaultAssignee: picks !== null ? null : defaultAssignee,
    folder: false,
    projectId,
    pickPeople: false,
    rows: false,
    rowDefaults: null,
    form: null,
  };
}

/** Возвращает источник `record_origins` и опциональную задачу-родителя для нажатой кнопки. */
export function triggerSourceMeta(trigger: SchemeButtonTrigger): {
  sourceRecord: { kind: 'project' | 'node' | 'task'; id: string };
  parentOrRelated: string | null;
} {
  if (trigger.kind === 'task_transition' || trigger.kind === 'task_action') {
    return {
      sourceRecord: { kind: 'task', id: trigger.taskId },
      parentOrRelated: trigger.taskId,
    };
  }
  if (trigger.kind === 'folder_action') {
    return { sourceRecord: { kind: 'node', id: trigger.nodeId }, parentOrRelated: null };
  }
  return { sourceRecord: { kind: 'project', id: trigger.projectId }, parentOrRelated: null };
}

/** Проверяет, есть ли уже незакрытая выдача по связи `edge` для `(sourceId, pickedFolderId)`. */
export function hasOpenSchemeEdgeTask(
  allTasks: readonly ProjectSchemeTaskRow[],
  cardId: string,
  edgeId: string,
  sourceId: string,
  pickedFolderId: string,
): boolean {
  const key = `${sourceId}:${pickedFolderId}`;
  return allTasks.some(
    (t) =>
      t.originCardId === cardId &&
      t.originStepId === `edge:${edgeId}` &&
      t.originValueKey === key &&
      !isFinalState(t.systemState as Parameters<typeof isFinalState>[0]),
  );
}

/** Возвращает целевые папки для одиночной карточки `card.quantity.kind === 'single'`. */
export function targetFoldersForSingleSchemeCard(
  ctx: SchemeButtonContext,
  card: ProjectSchemeCard,
): (ProjectNodeRow | null)[] {
  if (card.areaId === null) return [null];
  const area = ctx.scheme.areas.find((a) => a.id === card.areaId);
  if (!area) return [];
  return resolveScopedTargetFolders({
    folderTree: projectFolderTreeOf(ctx.project.folderTreeJson),
    allNodes: ctx.allNodes,
    sourceFolderId: ctx.sourceFolder?.id ?? null,
    targetTreeNodeId: area.treeNodeId,
  }) as ProjectNodeRow[];
}

/** Собирает дополнительные кастомные поля задачи для выбранной папки-получателя (`scheme_areas`). */
export function buildPickedFolderExtraFields(
  targetFolderFieldId: string | null,
  recipientFieldId: string | null,
  pickedFolderId: string,
  pickedAssignee: string | null,
): Record<string, unknown> {
  return {
    ...(targetFolderFieldId ? { [targetFolderFieldId]: pickedFolderId } : {}),
    ...(recipientFieldId && pickedAssignee ? { [recipientFieldId]: pickedAssignee } : {}),
  };
}
