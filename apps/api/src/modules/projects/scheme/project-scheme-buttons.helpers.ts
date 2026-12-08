import {
  ErrorCode,
  isFinalState,
  projectFolderTreeOf,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
  type StepInputDescriptor,
  type StepPickOption,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { SchemeButtonTrigger } from '../../../core/ports/project-scheme-buttons.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import {
  groupNodesByTreeNodeId,
  resolveScopedTargetFolders,
  resolveTaskSchemeCardId,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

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
  fieldIdByNumber: ReadonlyMap<number, string>;
  optionLabels: ReadonlyMap<string, string>;
}

/** Отбирает связи `mode='by_button'`, подходящие под нажатую кнопку проекта/папки/задачи. */
export function filterMatchingButtonEdges(params: {
  buttonEdges: readonly ProjectSchemeEdge[];
  trigger: SchemeButtonTrigger;
  sourceCardId: string | null;
  sourceAreaIds: ReadonlySet<string>;
  projectValues: Record<string, unknown>;
  sourceTask: ProjectSchemeTaskRow | null;
  fieldIdByNumber?: ReadonlyMap<number, string>;
}): ProjectSchemeEdge[] {
  const {
    buttonEdges,
    trigger,
    sourceCardId,
    sourceAreaIds,
    projectValues,
    sourceTask,
    fieldIdByNumber,
  } = params;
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
          evaluateSchemeCondition(
            edge.source.condition,
            { ...projectValues, ...(sourceTask?.customFields ?? {}) },
            fieldIdByNumber,
          )
        );
      case 'task_action':
        return (
          edge.source.kind === 'card' &&
          edge.source.cardId === sourceCardId &&
          edge.source.trigger === 'action' &&
          edge.source.actionId === trigger.actionId &&
          evaluateSchemeCondition(
            edge.source.condition,
            { ...projectValues, ...(sourceTask?.customFields ?? {}) },
            fieldIdByNumber,
          )
        );
    }
  });
}

/** Разрешает проект и исходную папку для нажатой кнопки проекта/папки/задачи. */
export async function resolveButtonTriggerLocation(
  tx: TransactionClient,
  trigger: SchemeButtonTrigger,
  taskRefs?: {
    refs: (
      ids: readonly string[],
      tx?: TransactionClient,
    ) => Promise<{ deleted: boolean; projectId?: string | null; nodeId?: string | null }[]>;
  },
): Promise<{ projectId: string | null; initialFolderId: string | null }> {
  if (trigger.kind === 'project_transition' || trigger.kind === 'project_action') {
    return { projectId: trigger.projectId, initialFolderId: null };
  }
  if (trigger.kind === 'folder_action') {
    return { projectId: trigger.projectId, initialFolderId: trigger.nodeId };
  }
  const [ref] = taskRefs ? await taskRefs.refs([trigger.taskId], tx) : [];
  return ref && !ref.deleted && ref.projectId
    ? { projectId: ref.projectId, initialFolderId: ref.nodeId ?? null }
    : { projectId: null, initialFolderId: null };
}

/** Приводит произвольный JSONB к плоскому объекту. */
export function asJsonRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** Собирает предзагруженный контекст нажатой кнопки из данных проекта, папок и задач. */
export function assembleSchemeButtonContext(params: {
  project: ProjectRow;
  scheme: ProjectSchemeDocument;
  buttonEdges: readonly ProjectSchemeEdge[];
  trigger: SchemeButtonTrigger;
  initialFolderId: string | null;
  allNodes: readonly ProjectNodeRow[];
  allTasks: readonly ProjectSchemeTaskRow[];
  fieldIdByNumber: ReadonlyMap<number, string>;
  optionLabels: ReadonlyMap<string, string>;
}): SchemeButtonContext | null {
  const { project, scheme, buttonEdges, trigger, initialFolderId, allNodes, allTasks } = params;
  const nodesById = new Map(allNodes.map((n) => [n.id, n] as const));
  const sourceTask =
    trigger.kind === 'task_transition' || trigger.kind === 'task_action'
      ? (allTasks.find((t) => t.id === trigger.taskId) ?? null)
      : null;
  if ((trigger.kind === 'task_transition' || trigger.kind === 'task_action') && !sourceTask) {
    return null;
  }
  const sourceFolderId = sourceTask ? sourceTask.nodeId : initialFolderId;
  const sourceCardId = sourceTask ? resolveTaskSchemeCardId(scheme, sourceTask, nodesById) : null;
  const sourceFolder = sourceFolderId ? (nodesById.get(sourceFolderId) ?? null) : null;
  const sourceAreaIds = new Set(
    sourceFolder?.treeNodeId
      ? scheme.areas.filter((a) => a.treeNodeId === sourceFolder.treeNodeId).map((a) => a.id)
      : [],
  );
  const projectValues = asJsonRecord(project.customFields);
  return {
    project,
    scheme,
    allNodes,
    allTasks,
    nodesById,
    nodesByTreeNodeId: groupNodesByTreeNodeId(allNodes),
    projectValues,
    sourceFolder,
    sourceTask,
    fieldIdByNumber: params.fieldIdByNumber,
    optionLabels: params.optionLabels,
    matchingEdges: filterMatchingButtonEdges({
      buttonEdges,
      trigger,
      sourceCardId,
      sourceAreaIds,
      projectValues,
      sourceTask,
      fieldIdByNumber: params.fieldIdByNumber,
    }),
  };
}

/** Собирает `StepInputDescriptor` для связи «по кнопке» схемы проекта (#38 п.8). */
export function buildSchemeEdgeStepDescriptor(params: {
  stepId: string;
  card: ProjectSchemeCard;
  projectId: string;
  picks: StepPickOption[] | null;
  defaultAssignee: { id: string; name: string } | null;
  pickPeople?: boolean;
}): StepInputDescriptor {
  const { stepId, card, projectId, picks, defaultAssignee, pickPeople = false } = params;
  const assignee =
    picks !== null
      ? card.quantity.kind === 'per_pick' && card.quantity.assignToPicked
        ? 'editable'
        : card.assignee.kind === 'ask' || !defaultAssignee
          ? 'required'
          : 'editable'
      : pickPeople
        ? null
        : card.assignee.kind === 'ask' || !defaultAssignee
          ? 'required'
          : 'editable';
  return {
    stepId,
    templateName: card.name,
    picks,
    assignee,
    defaultAssignee: picks !== null || pickPeople ? null : defaultAssignee,
    folder: false,
    projectId,
    pickPeople,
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

/** Проверяет, есть ли уже незакрытая выдача по связи `edge` для `(sourceId, valuePart)`. */
export function hasOpenSchemeEdgeTask(
  allTasks: readonly ProjectSchemeTaskRow[],
  cardId: string,
  edgeId: string,
  sourceId: string,
  valuePart: string,
): boolean {
  const key = `${sourceId}:${valuePart}`;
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

/**
 * Проверяет, что переданный пользователем `userId` активен и (в секретном проекте)
 * является не-наблюдателем проекта — иначе выбрасывает 422 `VALIDATION_ERROR` (ADR-0030).
 */
export async function assertButtonPickedUserAllowed(params: {
  tx: TransactionClient;
  project: ProjectRow;
  userId: string;
  profiles: UserProfileReader;
  participants: ProjectParticipantsRepository;
}): Promise<void> {
  const { tx, project, userId, profiles, participants } = params;
  const active = new Set(await profiles.filterActiveUserIds([userId], tx));
  if (!active.has(userId)) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Selected user is inactive or does not exist',
      { userId },
    );
  }
  if (project.visibility === 'secret') {
    const rows = await participants.rowsOfProject(project.id, tx);
    const allowed =
      project.managerId === userId ||
      rows.some((r) => r.userId === userId && r.source !== 'observer');
    if (!allowed) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Selected user is not an active member of this secret project',
        { userId, projectId: project.id },
      );
    }
  }
}
