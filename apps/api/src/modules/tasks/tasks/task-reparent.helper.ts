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
  ALL_PROJECT_ROLES,
  assertCanLeaveProject,
  type LockedProjectState,
} from './task-project-move.guard.js';
import type { TasksRepository } from './tasks.repository.js';

/** Безопасный верхний предел размера поддерева для синхронного HTTP-переноса ветки (#1965). */
export const MAX_SYNC_REPARENT_SUBTREE = 500;

/** Описание одного перенесённого потомка для батч-эмиссии `task.updated` (#1965). */
export interface CascadePlaceMoveEntry {
  taskId: string;
  prevProjectId: string | null;
  nextProjectId: string | null;
  prevNodeId: string | null;
  nextNodeId: string | null;
}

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
  /** Батчевая публикация `task.updated` для всех перенесённых потомков без N+1 (#1965). */
  emitMovedBatch: (tx: TransactionClient, moves: readonly CascadePlaceMoveEntry[]) => Promise<void>;
}

/**
 * Каскадно переносит всех живых потомков задачи в проект и папку нового родителя (#1965, Вариант А):
 * 1) проверяет лимит размера поддерева (`MAX_SYNC_REPARENT_SUBTREE`);
 * 2) СТРОГО ПЕРВЫМИ проверяет видимость и `canEdit` всех потомков (без оракула закрытых проектов);
 * 3) сверяет блокировку всех покидаемых проектов в `lockedProjects` (защита от TOCTOU) и право выноса;
 * 4) проверяет замки полей, стадию, область создания (`TaskCreationScope`) и состав целевого проекта;
 * 5) одним батчем обновляет `tasks`, одним батчем — `time_entries.project_id`, и батчем эмитит аудит.
 */
export async function cascadeSubtasksPlaceMove(
  tx: TransactionClient,
  repo: Pick<
    TasksRepository,
    'findLiveDescendants' | 'lockMany' | 'updatePlaceBulk' | 'findParticipantsByTaskIds'
  > &
    Partial<Pick<TasksRepository, 'syncTimeEntriesProject' | 'syncTimeEntriesProjectMany'>>,
  scope: Pick<TaskCreationScope, 'assertChange'>,
  rootTaskId: string,
  targetProjectId: string | null,
  targetNodeId: string | null,
  ctx: CascadePlaceMoveContext,
): Promise<string[]> {
  if (typeof repo.findLiveDescendants !== 'function') return [];
  const assertLimit = (len: number) => {
    if (len > MAX_SYNC_REPARENT_SUBTREE) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Subtree is too large for synchronous reparent',
        { count: len, limit: MAX_SYNC_REPARENT_SUBTREE },
      );
    }
  };
  const initial = await repo.findLiveDescendants(tx, rootTaskId, MAX_SYNC_REPARENT_SUBTREE + 1);
  if (initial.length === 0) return [];
  assertLimit(initial.length);

  let descendants = initial;
  if (typeof repo.lockMany === 'function') {
    await repo.lockMany(
      tx,
      initial.map((d) => d.id),
    );
    // Перечитываем потомков ПОСЛЕ захвата `FOR UPDATE` (защита от TOCTOU).
    descendants = await repo.findLiveDescendants(tx, rootTaskId, MAX_SYNC_REPARENT_SUBTREE + 1);
    if (descendants.length === 0) return [];
    assertLimit(descendants.length);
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

  const projectMgmtCache = new Map<string, boolean>();
  const canManageAny = ctx.actor.permissions.includes(Permission.TASK_MANAGE_ANY);

  // Шаг 1 (строго до проверок проектов!): проверяем видимость и `canEdit` каждого потомка,
  // чтобы не создавать оракул существования скрытой подзадачи в закрытом/архивном проекте.
  for (const child of toMove) {
    if (visibleSet !== null && !visibleSet.has(child.id)) {
      throw DomainException.forbidden('Cannot move subtasks without edit permission');
    }
    const isDirectEditor = child.creatorId === ctx.actor.id || child.assigneeId === ctx.actor.id;
    let isSourceMgmt = false;
    if (child.projectId) {
      if (!ctx.lockedProjects.has(child.projectId)) {
        throw DomainException.conflict('Task project changed, retry');
      }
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
  }

  // Шаг 2: проверяем право выноса из каждого уникального покидаемого проекта под `FOR UPDATE`.
  const leavingProjects = new Set<string>();
  for (const child of toMove) {
    if (child.projectId && child.projectId !== targetProjectId) {
      leavingProjects.add(child.projectId);
    }
  }
  for (const pid of leavingProjects) {
    const lockedState = ctx.lockedProjects.get(pid);
    if (!lockedState) throw DomainException.conflict('Task project changed, retry');
    await assertCanLeaveProject(ctx.projects, ctx.actor, pid, lockedState, tx);
  }

  // Шаг 3: проверяем стадии, замки полей, область создания (#665) и состав целевого проекта.
  const checkedScopes = new Set<string>();
  const targetMemberIds = new Set<string>();
  for (const child of toMove) {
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
  const projectChangedIds = toMove
    .filter((child) => child.projectId !== targetProjectId)
    .map((child) => child.id);
  if (projectChangedIds.length > 0) {
    if (typeof repo.syncTimeEntriesProjectMany === 'function') {
      await repo.syncTimeEntriesProjectMany(tx, projectChangedIds, targetProjectId);
    } else if (typeof repo.syncTimeEntriesProject === 'function') {
      for (const childId of projectChangedIds) {
        await repo.syncTimeEntriesProject(tx, childId, targetProjectId);
      }
    }
  }

  await ctx.emitMovedBatch(
    tx,
    toMove.map((child) => ({
      taskId: child.id,
      prevProjectId: child.projectId,
      nextProjectId: targetProjectId,
      prevNodeId: child.nodeId,
      nextNodeId: targetNodeId,
    })),
  );
  return ids;
}

/** Аргументы батч-публикации `task.updated` при каскадном переносе ветки (#1965). */
export interface CascadePlaceBatchArgs {
  tx: TransactionClient;
  actor: Pick<AuthUser, 'id'>;
  targetProjectId: string | null;
  moves: readonly CascadePlaceMoveEntry[];
}

/** Обёртка для вызова из `TaskFieldsWriter` без раздувания его строк. */
export function emitCascadeTaskPlaceMoveBatchFromArgs(
  repo: Pick<TasksRepository, 'findManyWithParticipants'>,
  eventBus: EventBus,
  a: CascadePlaceBatchArgs,
  projects?: ProjectReader,
): Promise<void> {
  return emitCascadeTaskPlaceMoveBatch(
    repo,
    eventBus,
    a.tx,
    a.actor,
    a.targetProjectId,
    a.moves,
    projects,
  );
}

/**
 * Батчевая публикация `task.updated` для всех потомков после каскадного переноса (#1965):
 * читает перенесённые задачи ОДНИМ запросом `findManyWithParticipants` и ОДИН раз проверяет
 * видимость/участников `targetProjectId` (без N+1 внутри 10-секундной транзакции).
 */
export async function emitCascadeTaskPlaceMoveBatch(
  repo: Pick<TasksRepository, 'findManyWithParticipants'>,
  eventBus: EventBus,
  tx: TransactionClient,
  actor: Pick<AuthUser, 'id'>,
  targetProjectId: string | null,
  moves: readonly CascadePlaceMoveEntry[],
  projects?: ProjectReader,
): Promise<void> {
  if (moves.length === 0) return;
  const rows = await repo.findManyWithParticipants(
    moves.map((m) => m.taskId),
    tx,
  );
  const rowById = new Map(rows.map((r) => [r.id, r]));

  // Один раз на каскад определяем видимость и состав целевого проекта (fail-closed W3-04).
  let visibility: 'open' | 'secret' | 'unknown' = 'open';
  let projectMembers = new Set<string>();
  if (targetProjectId) {
    if (
      !projects ||
      typeof projects.visibilityOf !== 'function' ||
      typeof projects.usersWithRoles !== 'function'
    ) {
      visibility = 'unknown';
    } else {
      const v = await projects.visibilityOf(targetProjectId, tx);
      if (v === 'open') {
        visibility = 'open';
      } else if (v === 'secret') {
        visibility = 'secret';
        projectMembers = new Set(
          await projects.usersWithRoles(targetProjectId, ALL_PROJECT_ROLES, tx),
        );
      } else {
        visibility = 'unknown';
      }
    }
  }

  for (const move of moves) {
    const after = rowById.get(move.taskId);
    if (!after) continue;
    const projectChanged = move.prevProjectId !== move.nextProjectId;
    const nodeChanged = move.prevNodeId !== move.nextNodeId;
    const fields: string[] = [];
    if (projectChanged) fields.push('projectId');
    if (nodeChanged) fields.push('nodeId');
    if (fields.length === 0) continue;

    const rawAudience = audienceIds(after, [after.assigneeId]);
    let audience = rawAudience;
    if (after.projectId && rawAudience.length > 0 && visibility !== 'open') {
      const direct =
        projectChanged && Boolean(after.systemState) && after.systemState !== 'closed'
          ? [after.creatorId, after.assigneeId, ...after.participants.map((p) => p.userId)]
          : [];
      const extraAllowed = new Set<string>([...direct, ...(projectChanged ? [actor.id] : [])]);
      audience = rawAudience.filter(
        (uid) => extraAllowed.has(uid) || (visibility === 'secret' && projectMembers.has(uid)),
      );
    }

    await eventBus.emit(
      tx,
      TASK_EVENTS.UPDATED,
      {
        taskId: move.taskId,
        number: after.number,
        audience,
        fields,
        ...(projectChanged
          ? { projectId: move.nextProjectId, previousProjectId: move.prevProjectId }
          : {}),
        ...(nodeChanged ? { nodeId: move.nextNodeId, previousNodeId: move.prevNodeId } : {}),
        parentId: after.parentId,
      },
      { actorId: actor.id, aggregateType: 'task', aggregateId: move.taskId },
    );
  }
}
