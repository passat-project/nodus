import { ErrorCode, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { TaskProjectRights } from '../access/task-project-rights.js';
import type { Viewer } from '../access/task-visibility.js';
import { cascadeSubtasksNodeMove } from './task-branch.js';
import type { TaskCreationScope } from './task-creation-scope.service.js';
import type { TaskEditBody } from './task-edit.service.js';
import type { TaskFieldsWriter } from './task-fields.writer.js';
import {
  assertSecretProjectFolderAccess,
  type LockedProjectState,
} from './task-project-move.guard.js';
import { cascadeSubtasksPlaceMove } from './task-reparent.helper.js';
import type { TasksQueryService } from './tasks-query.service.js';
import type { TasksRepository } from './tasks.repository.js';

/** Снимок места и статуса родительской задачи при смене родителя (#1965). */
export interface ReparentParentSnap {
  projectId: string | null;
  nodeId: string | null;
  systemState: string;
}

/** Итог предварительной проверки смены родителя до транзакции (#1965). */
export interface PreparedReparent {
  reparenting: boolean;
  nextParentSnap: ReparentParentSnap | null;
  effectiveBody: TaskEditBody;
}

/** Создаёт 409-ошибку для закрытого старого или нового родителя. */
export const closedParentError = (parentId: string) =>
  new DomainException(ErrorCode.TASK_PARENT_CLOSED, 'Parent task is closed', { parentId }, 409);

/** Создаёт 409-ошибку для попытки сменить/снять родителя у закрытой задачи. */
export const closedTaskReparentError = (taskId: string) =>
  new DomainException(
    ErrorCode.TASK_CLOSED_REPARENT,
    'Cannot change parent of a closed task',
    { taskId },
    409,
  );

/**
 * Проверяет права и закрытость задачи/родителей до транзакции и при привязке к новому
 * родителю наследует его `projectId`/`nodeId` в `effectiveBody` (Вариант А, #1965).
 */
export async function prepareReparentBeforeTx(params: {
  user: AuthUser;
  id: string;
  row: {
    parentId: string | null;
    projectId: string | null;
    nodeId: string | null;
    systemState: string;
  };
  body: TaskEditBody;
  projects: ProjectReader;
  viewer: Viewer | undefined;
  assertCanEditParent: (
    user: AuthUser,
    parentId: string,
    tx?: TransactionClient,
    viewer?: Viewer,
  ) => Promise<ReparentParentSnap>;
}): Promise<PreparedReparent> {
  const { user, id, row, body, projects, viewer, assertCanEditParent } = params;
  if (body.parentId === id) {
    throw new DomainException(ErrorCode.TASK_PARENT_CYCLE, 'Task cannot be its own parent');
  }
  const reparenting = body.parentId !== undefined && body.parentId !== row.parentId;
  let nextParentSnap: ReparentParentSnap | null = null;
  if (reparenting) {
    if (row.systemState === 'closed') throw closedTaskReparentError(id);
    if (body.parentId) {
      nextParentSnap = await assertCanEditParent(user, body.parentId, undefined, viewer);
      if (nextParentSnap.systemState === 'closed') throw closedParentError(body.parentId);
      // Явно переданные `projectId`/`nodeId` не могут расходиться с местом нового родителя (#1965):
      // иначе прямой API-вызов `{ parentId, projectId: row.projectId }` обошёл бы наследование места и гварды.
      if (body.projectId !== undefined && body.projectId !== nextParentSnap.projectId) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Project must match the new parent task',
        );
      }
      if (body.nodeId !== undefined) {
        // Для закрытого проекта сначала проверяем членство в проекте (без оракула `nodeId` #1794/#1965).
        if (nextParentSnap.projectId) {
          await assertSecretProjectFolderAccess(projects, user, nextParentSnap.projectId);
        }
        if (body.nodeId !== nextParentSnap.nodeId) {
          throw new DomainException(
            ErrorCode.VALIDATION_FAILED,
            'Folder must match the new parent task',
          );
        }
      }
    }
    if (row.parentId) {
      const oldParent = await assertCanEditParent(user, row.parentId, undefined, viewer);
      if (oldParent.systemState === 'closed') throw closedParentError(row.parentId);
    }
  }
  const effectiveBody: TaskEditBody =
    reparenting && nextParentSnap
      ? {
          ...body,
          ...(nextParentSnap.projectId !== row.projectId
            ? { projectId: nextParentSnap.projectId }
            : {}),
          ...(nextParentSnap.nodeId !== row.nodeId ? { nodeId: nextParentSnap.nodeId } : {}),
        }
      : body;
  return { reparenting, nextParentSnap, effectiveBody };
}

/** Перепроверяет права и актуальность места/статуса родителей под `FOR UPDATE` в tx (#1965). */
export async function verifyReparentInTx(params: {
  tx: TransactionClient;
  user: AuthUser;
  fresh: { parentId: string | null };
  effectiveBody: TaskEditBody;
  nextParentSnap: ReparentParentSnap | null;
  viewer: Viewer | undefined;
  assertCanEditParent: (
    user: AuthUser,
    parentId: string,
    tx?: TransactionClient,
    viewer?: Viewer,
  ) => Promise<ReparentParentSnap>;
}): Promise<void> {
  const { tx, user, fresh, effectiveBody, nextParentSnap, viewer, assertCanEditParent } = params;
  if (effectiveBody.parentId === undefined || effectiveBody.parentId === fresh.parentId) return;
  if (effectiveBody.parentId) {
    const freshNext = await assertCanEditParent(user, effectiveBody.parentId, tx, viewer);
    if (freshNext.systemState === 'closed') throw closedParentError(effectiveBody.parentId);
    if (
      nextParentSnap &&
      (freshNext.projectId !== nextParentSnap.projectId ||
        freshNext.nodeId !== nextParentSnap.nodeId)
    ) {
      throw DomainException.conflict('Parent task location changed, retry');
    }
  }
  if (fresh.parentId) {
    const freshOld = await assertCanEditParent(user, fresh.parentId, tx, viewer);
    if (freshOld.systemState === 'closed') throw closedParentError(fresh.parentId);
  }
}

/** Выполняет каскадный перенос подзадач после смены родителя (#1965) или папки (#557). */
export async function runSubtasksPlaceCascade(args: {
  tx: TransactionClient;
  user: AuthUser;
  id: string;
  fresh: { nodeId: string | null };
  effectiveBody: TaskEditBody;
  reparenting: boolean;
  hasNextParent: boolean;
  changingProject: boolean;
  targetProjectId: string | null;
  targetNodeId: string | null;
  lockedProjects: ReadonlyMap<string, LockedProjectState>;
  viewer: Viewer | undefined;
  deps: {
    repo: TasksRepository;
    scope: TaskCreationScope;
    projects: ProjectReader;
    catalog: ProcessCatalogReader;
    projectRights: TaskProjectRights;
    query: TasksQueryService;
    writer: TaskFieldsWriter;
    assertMembers: (
      u: AuthUser,
      pid: string,
      uids: readonly string[],
      tx: TransactionClient,
    ) => Promise<void>;
  };
}): Promise<void> {
  const { tx, user, id, fresh, effectiveBody, reparenting, hasNextParent, changingProject } = args;
  const { targetProjectId, targetNodeId, lockedProjects, viewer, deps } = args;
  const visibleIds =
    typeof deps.query.visibleIdsAmong === 'function'
      ? (childIds: readonly string[]) => deps.query.visibleIdsAmong(user, childIds, tx, viewer)
      : undefined;
  if (reparenting && hasNextParent && (changingProject || targetNodeId !== fresh.nodeId)) {
    await cascadeSubtasksPlaceMove(tx, deps.repo, deps.scope, id, targetProjectId, targetNodeId, {
      actor: user,
      projects: deps.projects,
      catalog: deps.catalog,
      lockedProjects,
      isProjectManagementFor: async (pid) =>
        (await deps.projectRights.supplement(new Set(), user.id, pid, tx)).has('creator'),
      assertMembers: deps.assertMembers,
      ...(visibleIds ? { visibleIds } : {}),
      emitMovedBatch: (innerTx, moves) =>
        deps.writer.emitCascadePlaceMoveBatch({
          tx: innerTx,
          actor: user,
          targetProjectId,
          moves,
        }),
    });
  } else if (
    effectiveBody.nodeId !== undefined &&
    effectiveBody.nodeId !== fresh.nodeId &&
    !changingProject
  ) {
    const isProjectManagement = targetProjectId
      ? (await deps.projectRights.supplement(new Set(), user.id, targetProjectId, tx)).has(
          'creator',
        )
      : false;
    await cascadeSubtasksNodeMove(
      tx,
      deps.repo,
      deps.scope,
      id,
      targetProjectId,
      effectiveBody.nodeId,
      {
        actor: user,
        isProjectManagement,
        catalog: deps.catalog,
        ...(visibleIds ? { visibleIds } : {}),
        emitMoved: (innerTx, cid, prevNid, nextId) =>
          deps.writer.emitCascadeNodeMove(innerTx, user, cid, prevNid, nextId),
      },
    );
  }
}

/** Вычисляет итоговые `targetProjectId`, `targetNodeId` и флаг смены проекта для патча (#1965). */
export function resolveTargetPlace(
  fresh: { projectId: string | null; nodeId: string | null },
  body: Pick<TaskEditBody, 'projectId' | 'nodeId'>,
) {
  const targetProjectId = body.projectId === undefined ? fresh.projectId : body.projectId;
  const changingProject = body.projectId !== undefined && body.projectId !== fresh.projectId;
  const targetNodeId =
    body.nodeId !== undefined ? body.nodeId : changingProject ? null : fresh.nodeId;
  return { targetProjectId, targetNodeId, changingProject };
}

/** Применяет поля, пересчитывает формулы и скрытое автоназвание внутри tx (#380, #632). */
export async function applyTaskEditFields(args: {
  tx: TransactionClient;
  user: AuthUser;
  row: {
    id: string;
    number: number;
    typeId: string;
    parentId: string | null;
    assigneeId: string;
    projectId: string | null;
    nodeId: string | null;
  };
  body: TaskEditBody;
  fields: readonly string[];
  writer: TaskFieldsWriter;
  formulas: {
    recalcOwnAfterValuesChange: (
      tx: TransactionClient,
      uid: string,
      tid: string,
      fids: string[],
    ) => Promise<void>;
  };
  recomputeTitle: () => Promise<void>;
}): Promise<void> {
  const { tx, user, row, body, fields, writer, formulas, recomputeTitle } = args;
  const { customFieldChanges } = await writer.apply(
    tx,
    user,
    row,
    {
      title: body.title,
      description: body.description,
      priority: body.priority,
      plannedMinutes: body.plannedMinutes,
      parentId: body.parentId,
      projectId: body.projectId,
      nodeId: body.nodeId,
      deadline: body.deadline,
      assigneeId: body.assigneeId,
      customFields: body.customFields,
    },
    fields,
    { ...(body.lockReason !== undefined ? { lockReason: body.lockReason } : {}) },
  );
  if (customFieldChanges.length > 0) {
    await formulas.recalcOwnAfterValuesChange(
      tx,
      user.id,
      row.id,
      customFieldChanges.map((change) => change.fieldId),
    );
  }
  await recomputeTitle();
}
