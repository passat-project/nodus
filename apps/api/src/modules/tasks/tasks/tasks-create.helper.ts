import {
  ErrorCode,
  TASK_EVENTS,
  type AuthUser,
  type CreateTaskBody,
  type ProcessType,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import type { ParticipantRows } from './task-create.tx.js';
import { participantRows } from './task-create.mapper.js';
import type { TaskCreationScope } from './task-creation-scope.service.js';
import { filterActiveTaskAudience } from './task-project-move.guard.js';
import type { TaskListRow } from './task-row.js';

/** Вспомогательные функции подготовки места создания и публикации удаления задачи в `TasksService`. */

/** Снимок родительской задачи, необходимый для наследования места создания и конфиденциальности. */
export interface ParentPlaceSnapshot {
  projectId: string | null;
  nodeId: string | null;
  systemState: string;
  confidential?: boolean;
}

/** Проверяет закрытость родителя и вычисляет предварительные `projectId`/`nodeId` до Фазы A (#1808 Р8). */
export async function validateEarlyParentAndPlace(params: {
  user: AuthUser;
  input: CreateTaskBody;
  projects: ProjectReader;
  assertCanEditParent: (user: AuthUser, parentId: string) => Promise<ParentPlaceSnapshot>;
}): Promise<{
  parent: ParentPlaceSnapshot | null;
  preProjectId: string | null;
  preNodeId: string | null;
}> {
  const { user, input, projects, assertCanEditParent } = params;
  let parent: ParentPlaceSnapshot | null = null;
  if (input.parentId) {
    parent = await assertCanEditParent(user, input.parentId);
    // Закрытая задача фиксирована (#557): подзадачи к ней добавлять нельзя.
    if (parent.systemState === 'closed') {
      throw new DomainException(
        ErrorCode.TASK_PARENT_CLOSED,
        'Cannot add subtask to a closed task',
        { parentId: input.parentId },
        409,
      );
    }
  }
  const preProjectId = input.projectId ?? parent?.projectId ?? null;
  const preNodeId =
    input.nodeId ?? (parent?.nodeId && preProjectId === parent.projectId ? parent.nodeId : null);
  if (input.nodeId && !preProjectId) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'nodeId requires projectId', {
      nodeId: input.nodeId,
    });
  }
  if (input.projectId) {
    await projects.assertTaskProjectVisible(user, input.projectId);
  }
  if (input.nodeId && preProjectId) {
    await projects.assertNodeAllowed(preProjectId, input.nodeId);
  }
  return { parent, preProjectId, preNodeId };
}

/** Применяет наследование места от родителя и проверяет состав, проект, узел и область создания. */
export async function inheritParentAndValidateCreateTarget(params: {
  user: AuthUser;
  type: ProcessType;
  input: CreateTaskBody;
  initialBody: CreateTaskBody;
  parent: ParentPlaceSnapshot | null;
  preProjectId: string | null;
  projects: ProjectReader;
  scope: TaskCreationScope;
  assertCanEditParent: (user: AuthUser, parentId: string) => Promise<ParentPlaceSnapshot>;
  assertActiveUsers: (ids: string[]) => Promise<void>;
}): Promise<{
  body: CreateTaskBody;
  assigneeId: string;
  participants: ParticipantRows;
}> {
  const {
    user,
    type,
    input,
    initialBody,
    parent: initialParent,
    preProjectId,
    projects,
    scope,
    assertCanEditParent,
    assertActiveUsers,
  } = params;
  let body = initialBody;
  let parent = initialParent;
  if (body.parentId) {
    if (!parent) {
      parent = await assertCanEditParent(user, body.parentId);
      if (parent.systemState === 'closed') {
        throw new DomainException(
          ErrorCode.TASK_PARENT_CLOSED,
          'Cannot add subtask to a closed task',
          { parentId: body.parentId },
          409,
        );
      }
    }
    if (!body.projectId && parent.projectId) body = { ...body, projectId: parent.projectId };
    // Подзадачу из секретного проекта нельзя выносить в открытый/чужой проект или без проекта (W3-08).
    if (
      parent.projectId &&
      body.projectId !== parent.projectId &&
      typeof projects.visibilityOf === 'function'
    ) {
      const parentVisibility = await projects.visibilityOf(parent.projectId);
      if (parentVisibility === 'secret') {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Subtask of a secret project task must remain in the same project',
          { parentId: body.parentId, projectId: body.projectId ?? null },
        );
      }
    }
    // Узел структуры наследуется только внутри того же проекта: если пресет
    // формы перевёл подзадачу в другой проект, чужой nodeId не переносится (#1390).
    if (!body.nodeId && parent.nodeId && body.projectId === parent.projectId) {
      body = { ...body, nodeId: parent.nodeId };
    }
  }
  const assigneeId = body.assigneeId ?? user.id;
  const participants = participantRows(body, user.id, assigneeId);
  await assertActiveUsers([assigneeId, ...participants.map((p) => p.userId)]);
  if (body.projectId) {
    if (body.projectId !== input.projectId) {
      await projects.assertTaskProjectVisible(user, body.projectId);
    }
    // Право привлекать внешних участников в задачу закрытого проекта (#1794):
    // только рабочий участник проекта или `project.manage`.
    const taskMemberIds = [user.id, assigneeId, ...participants.map((p) => p.userId)];
    if (projects.assertTaskMembersAllowed) {
      await projects.assertTaskMembersAllowed(user, body.projectId, taskMemberIds);
    } else {
      await projects.assertMembersAllowed(body.projectId, taskMemberIds);
    }
  }
  if (body.nodeId) {
    if (!body.projectId) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'nodeId requires projectId', {
        nodeId: body.nodeId,
      });
    }
    if (body.nodeId !== input.nodeId || body.projectId !== preProjectId) {
      await projects.assertNodeAllowed(body.projectId, body.nodeId);
    }
  }
  // «Где создаётся» (#665): тип проекта, папка и «без проекта» проверяются
  // ПОСЛЕ наследования проекта/узла от родителя.
  await scope.assertCreate(type, {
    projectId: body.projectId ?? null,
    nodeId: body.nodeId ?? null,
  });
  return { body, assigneeId, participants };
}

/** Публикует доменное событие удаления задачи `task.deleted` со всей аудиторией и ролями (#1545, #1794). */
export async function emitTaskDeletedEvent(params: {
  eventBus: EventBus;
  projects: ProjectReader;
  tx: TransactionClient;
  actorId: string;
  taskId: string;
  row: TaskListRow;
  parentAudience: readonly string[];
}): Promise<void> {
  const { eventBus, projects, tx, actorId, taskId, row, parentAudience } = params;
  const audience = await filterActiveTaskAudience(projects, row, audienceIds(row), tx);
  await eventBus.emit(
    tx,
    TASK_EVENTS.DELETED,
    // projectId — пересчёт участия «из задач» (Р2): событие удаления
    // снимает строки task-источника. nodeId/parentId — формулы-агрегаты
    // папки и подзадач (#632): состав выборок изменился.
    {
      taskId,
      number: row.number,
      title: row.title,
      audience,
      // Роли для уведомления об удалении (#1545): ответственный и
      // соисполнители должны узнать, что задачу сняли; наблюдатели —
      // нет (их канал — чат задачи, по конвенции #996).
      assigneeId: row.assigneeId ?? null,
      coexecutorIds: row.participants.filter((p) => p.role === 'coexecutor').map((p) => p.userId),
      projectId: row.projectId,
      nodeId: row.nodeId,
      parentId: row.parentId,
      ...(parentAudience.length > 0 ? { parentAudience } : {}),
    },
    { actorId, aggregateType: 'task', aggregateId: taskId },
  );
}

/**
 * Под `FOR UPDATE` родительской задачи проверяет, что родитель жив и не закрыт,
 * запрещает вынос подзадачи секретного проекта и возвращает эффективный `confidential` (W3-08, W3-13).
 */
export async function validateLockedParentInTx(
  deps: {
    repo: {
      lock?: (tx: TransactionClient, id: string) => Promise<void>;
      lockTree?: (tx: TransactionClient) => Promise<void>;
      findWithParticipants?: (
        id: string,
        tx: TransactionClient,
      ) => Promise<{
        deletedAt?: Date | null;
        systemState: string;
        confidential?: boolean;
        projectId: string | null;
      }>;
    };
    projects: Pick<ProjectReader, 'visibilityOf'>;
  },
  tx: TransactionClient,
  parentId: string | null | undefined,
  bodyProjectId: string | null | undefined,
  planConfidential?: boolean,
): Promise<boolean> {
  let effectiveConfidential = Boolean(planConfidential);
  if (!parentId || typeof deps.repo.lock !== 'function') return effectiveConfidential;
  if (typeof deps.repo.lockTree === 'function') await deps.repo.lockTree(tx);
  await deps.repo.lock(tx, parentId);
  const parent =
    typeof deps.repo.findWithParticipants === 'function'
      ? await deps.repo.findWithParticipants(parentId, tx).catch(() => null)
      : null;
  if (parent && 'deletedAt' in parent && parent.deletedAt != null) {
    throw DomainException.notFound('Parent task not found');
  }
  if (parent?.systemState === 'closed') {
    throw new DomainException(
      ErrorCode.TASK_PARENT_CLOSED,
      'Parent task is closed',
      { parentId },
      409,
    );
  }
  if (parent?.confidential) effectiveConfidential = true;
  if (parent?.projectId && (bodyProjectId ?? null) !== parent.projectId) {
    const parentVisibility =
      typeof deps.projects.visibilityOf === 'function'
        ? await deps.projects.visibilityOf(parent.projectId, tx)
        : null;
    if (parentVisibility === 'secret') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Subtask of a secret project task must remain in the same project',
        { parentId, projectId: bodyProjectId ?? null },
      );
    }
  }
  return effectiveConfidential;
}
