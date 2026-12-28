import {
  ErrorCode,
  fieldLocksOf,
  lockActorOf,
  lockDenialOf,
  Permission,
  TASK_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import type { TaskCreationScope } from './task-creation-scope.service.js';
import {
  assertCanLeaveProject,
  filterActiveTaskAudience,
  filterSecretProjectAudience,
  type LockedProjectState,
} from './task-project-move.guard.js';
import type { TasksRepository } from './tasks.repository.js';

/** Контекст каскадного переноса проекта и папки у живых потомков при смене родителя (#1965). */
export interface CascadePlaceMoveContext {
  actor: AuthUser;
  projects: ProjectReader;
  catalog: ProcessCatalogReader;
  lockedProjects: ReadonlyMap<string, LockedProjectState>;
  /** Проекты, в которых актёр имеет права руководства (супервайзер). */
  isProjectManagementFor: (projectId: string) => Promise<boolean>;
  /** Проверка допуска состава участников задачи в целевой проект. */
  assertMembers: (
    actor: AuthUser,
    projectId: string,
    userIds: readonly string[],
    tx: TransactionClient,
  ) => Promise<void>;
  /** Возвращает ID видимых актёру задач среди переданного набора. */
  visibleIds?: (ids: readonly string[]) => Promise<string[]>;
  /** Публикует `task.updated` для перенесённого потомка. */
  emitMoved: (
    tx: TransactionClient,
    childId: string,
    prevProjectId: string | null,
    nextProjectId: string | null,
    prevNodeId: string | null,
    nextNodeId: string | null,
  ) => Promise<void>;
}

/**
 * Каскадно переносит всех живых потомков задачи в проект и папку нового родителя (#1965, Вариант А):
 * блокирует потомков `FOR UPDATE ORDER BY id ASC`, проверяет видимость, права, замки/стадию,
 * возможность покинуть старый проект, состав участников целевого проекта и область создания (#665),
 * обновляет `project_id`/`node_id`, переносит `time_entries.project_id` и эмитит аудит.
 */
export async function cascadeSubtasksPlaceMove(
  tx: TransactionClient,
  repo: Pick<
    TasksRepository,
    | 'findLiveDescendants'
    | 'lockMany'
    | 'updatePlaceBulk'
    | 'syncTimeEntriesProject'
    | 'findParticipantsByTaskIds'
  >,
  scope: Pick<TaskCreationScope, 'assertChange'>,
  rootTaskId: string,
  targetProjectId: string | null,
  targetNodeId: string | null,
  ctx: CascadePlaceMoveContext,
): Promise<string[]> {
  if (typeof repo.findLiveDescendants !== 'function') return [];
  const initial = await repo.findLiveDescendants(tx, rootTaskId);
  if (initial.length === 0) return [];

  let descendants = initial;
  if (typeof repo.lockMany === 'function') {
    await repo.lockMany(
      tx,
      initial.map((d) => d.id),
    );
    // Перечитываем потомков ПОСЛЕ захвата `FOR UPDATE` (защита от TOCTOU).
    descendants = await repo.findLiveDescendants(tx, rootTaskId);
    if (descendants.length === 0) return [];
  }

  const toMove = descendants.filter(
    (d) => d.projectId !== targetProjectId || d.nodeId !== targetNodeId,
  );
  if (toMove.length === 0) return [];

  const ids = toMove.map((d) => d.id);
  const stageIds = [...new Set(toMove.map((d) => d.stageId).filter(Boolean))];
  const stages =
    stageIds.length > 0 && typeof ctx.catalog.stagesByIds === 'function'
      ? new Map((await ctx.catalog.stagesByIds(stageIds, tx)).map((s) => [s.id, s]))
      : new Map<string, { readOnlyFields?: readonly string[] }>();

  const visibleSet = ctx.visibleIds ? new Set(await ctx.visibleIds(ids)) : null;
  const participantsByTask =
    targetProjectId && typeof repo.findParticipantsByTaskIds === 'function'
      ? await repo.findParticipantsByTaskIds(tx, ids)
      : new Map<string, string[]>();

  // Проверяем право выноса из каждого уникального покидаемого проекта под уже взятым локом.
  const leavingProjects = new Set<string>();
  for (const child of toMove) {
    if (child.projectId && child.projectId !== targetProjectId) {
      leavingProjects.add(child.projectId);
    }
  }
  for (const pid of leavingProjects) {
    await assertCanLeaveProject(ctx.projects, ctx.actor, pid, ctx.lockedProjects.get(pid), tx);
  }

  const projectMgmtCache = new Map<string, boolean>();
  const checkedScopes = new Set<string>();
  const targetMemberIds = new Set<string>();

  for (const child of toMove) {
    if (visibleSet !== null && !visibleSet.has(child.id)) {
      throw DomainException.forbidden('Cannot move subtasks without edit permission');
    }
    const isDirectEditor = child.creatorId === ctx.actor.id || child.assigneeId === ctx.actor.id;
    const canManageAny = ctx.actor.permissions.includes(Permission.TASK_MANAGE_ANY);
    let isSourceMgmt = false;
    if (child.projectId) {
      const cached = projectMgmtCache.get(child.projectId);
      if (cached !== undefined) {
        isSourceMgmt = cached;
      } else {
        isSourceMgmt = await ctx.isProjectManagementFor(child.projectId);
        projectMgmtCache.set(child.projectId, isSourceMgmt);
      }
    }
    const canEditChild = child.confidential
      ? isDirectEditor
      : isDirectEditor || canManageAny || isSourceMgmt;
    if (!canEditChild) {
      throw DomainException.forbidden('Cannot move subtasks without edit permission');
    }
    if (child.stageId && stages.get(child.stageId)?.readOnlyFields?.includes('project')) {
      throw new DomainException(
        ErrorCode.STAGE_FIELD_READ_ONLY,
        'Field is read-only on the current stage',
        { fields: ['project'] },
      );
    }
    const locks = fieldLocksOf(child.fieldLocks);
    if (locks.project) {
      const denial = lockDenialOf(
        locks,
        ['project'],
        lockActorOf(ctx.actor, child.creatorId ?? ''),
        undefined,
      );
      if (denial) {
        throw new DomainException(ErrorCode.FIELD_LOCKED, 'Subtask project is locked', denial, 422);
      }
    }
    const scopeKey = `${child.typeId}:${child.projectId ?? ''}:${child.nodeId ?? ''}`;
    if (!checkedScopes.has(scopeKey)) {
      await scope.assertChange(
        { typeId: child.typeId, projectId: child.projectId, nodeId: child.nodeId },
        { projectId: targetProjectId, nodeId: targetNodeId },
        tx,
      );
      checkedScopes.add(scopeKey);
    }
    if (targetProjectId && child.projectId !== targetProjectId) {
      targetMemberIds.add(child.creatorId);
      targetMemberIds.add(child.assigneeId);
      for (const uid of participantsByTask.get(child.id) ?? []) {
        targetMemberIds.add(uid);
      }
    }
  }

  if (targetProjectId && targetMemberIds.size > 0) {
    await ctx.assertMembers(ctx.actor, targetProjectId, [...targetMemberIds], tx);
  }

  await repo.updatePlaceBulk(tx, ids, targetProjectId, targetNodeId);
  for (const child of toMove) {
    if (child.projectId !== targetProjectId && typeof repo.syncTimeEntriesProject === 'function') {
      await repo.syncTimeEntriesProject(tx, child.id, targetProjectId);
    }
    await ctx.emitMoved(tx, child.id, child.projectId, targetProjectId, child.nodeId, targetNodeId);
  }
  return ids;
}

/** Аргументы публикации `task.updated` при каскадном переносе проекта/папки (#1965). */
export interface CascadePlaceEmitArgs {
  tx: TransactionClient;
  actor: Pick<AuthUser, 'id'>;
  taskId: string;
  prevPid: string | null;
  nextPid: string | null;
  prevNid: string | null;
  nextNid: string | null;
}

/** Публикует `task.updated` для подзадачи после каскадного переноса проекта и/или папки (#1965). */
export function emitCascadeTaskPlaceMoveFromArgs(
  repo: Pick<TasksRepository, 'findWithParticipants'>,
  eventBus: EventBus,
  a: CascadePlaceEmitArgs,
  projects?: ProjectReader,
): Promise<void> {
  return emitCascadeTaskPlaceMove(
    repo,
    eventBus,
    a.tx,
    a.actor,
    a.taskId,
    a.prevPid,
    a.nextPid,
    a.prevNid,
    a.nextNid,
    projects,
  );
}

/** Публикует `task.updated` для подзадачи после каскадного переноса проекта и/или папки (#1965). */
export async function emitCascadeTaskPlaceMove(
  repo: Pick<TasksRepository, 'findWithParticipants'>,
  eventBus: EventBus,
  tx: TransactionClient,
  actor: Pick<AuthUser, 'id'>,
  taskId: string,
  prevProjectId: string | null,
  nextProjectId: string | null,
  prevNodeId: string | null,
  nextNodeId: string | null,
  projects?: ProjectReader,
): Promise<void> {
  const after = await repo.findWithParticipants(taskId, tx);
  const projectChanged = prevProjectId !== nextProjectId;
  const nodeChanged = prevNodeId !== nextNodeId;
  const fields: string[] = [];
  if (projectChanged) fields.push('projectId');
  if (nodeChanged) fields.push('nodeId');
  if (fields.length === 0) return;

  const rawAudience = audienceIds(after, [after.assigneeId]);
  // Чистый перенос папки без смены проекта идёт только участникам секретного проекта (#1794);
  // при смене проекта аудитория активной задачи отбирается через `filterActiveTaskAudience`.
  const audience = projectChanged
    ? await filterActiveTaskAudience(projects, after, rawAudience, tx, [actor.id])
    : await filterSecretProjectAudience(projects, after.projectId, rawAudience, tx);

  await eventBus.emit(
    tx,
    TASK_EVENTS.UPDATED,
    {
      taskId,
      number: after.number,
      audience,
      fields,
      ...(projectChanged ? { projectId: nextProjectId, previousProjectId: prevProjectId } : {}),
      ...(nodeChanged ? { nodeId: nextNodeId, previousNodeId: prevNodeId } : {}),
      parentId: after.parentId,
    },
    { actorId: actor.id, aggregateType: 'task', aggregateId: taskId },
  );
}
