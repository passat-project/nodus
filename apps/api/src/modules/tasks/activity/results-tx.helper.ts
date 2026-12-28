import {
  ErrorCode,
  isFinalState,
  stripRichTextToPlain,
  TASK_EVENTS,
  type AuthUser,
  type TaskResultCreateBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ChatMessageAccess } from '../../chat/message-access.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { actorRoles, buildTaskAccessOptions, taskAccess } from '../access/task-access.js';
import type { TaskProjectRights } from '../access/task-project-rights.js';
import { assertTaskVisibleInTx } from '../attachments/task-attachments-privacy.helper.js';
import type { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import type { TasksRepository } from '../tasks/tasks.repository.js';
import {
  countTotalResultFiles,
  extractDirectResultFileIds,
  hydrateTaskResultFiles,
  jsonUuidList,
  resolveFilesForResult,
  toSystemResultFiles,
  type ResultFilesHydrationDeps,
} from './result-files.helper.js';
import type { ResultRevisions } from './result-revisions.js';
import {
  finishResultMutation,
  loadModifiableResult,
  prepareResultCreate,
  validateResultCreateLinks,
  type ResultEventTaskLike,
} from './results-mutation.helper.js';
import type { ResultsRepository } from './results.repository.js';

/** Полные права и свежая строка задачи, полученные под `FOR UPDATE tasks`. */
export interface LockedTaskContext {
  task: ResultEventTaskLike;
  access: ReturnType<typeof taskAccess>;
}

/**
 * Берёт `FOR UPDATE tasks`, перечитывает живую строку задачи в транзакции, проверяет
 * её актуальную видимость (`assertTaskVisibleInTx`) и пересчитывает права `taskAccess` (#1848).
 * Если опциональный `tasksRepo` не передан (в изолированных unit-тестах), использует `fallbackRow`.
 */
export async function loadLockedTaskForResult(
  tx: TransactionClient,
  taskId: string,
  user: AuthUser,
  fallbackRow: ResultEventTaskLike,
  deps: {
    tasksRepo?: TasksRepository;
    projects?: ProjectReader;
    projectRights?: TaskProjectRights;
  },
): Promise<LockedTaskContext> {
  let task: ResultEventTaskLike = fallbackRow;
  if (deps.tasksRepo) {
    await deps.tasksRepo.lock(tx, taskId);
    if (typeof deps.tasksRepo.findPressRecord === 'function') {
      const fresh = await deps.tasksRepo.findPressRecord(taskId, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Task not found');
      }
      await assertTaskVisibleInTx(deps.projects, user, fresh, tx);
      task = {
        id: fresh.id,
        number: fresh.number,
        projectId: fresh.projectId,
        systemState: fresh.systemState,
        confidential: fresh.confidential,
        typeId: fresh.typeId,
        creatorId: fresh.creatorId,
        assigneeId: fresh.assigneeId,
        participants: fresh.participants,
      };
    }
  }
  const baseRoles = actorRoles(task, user.id);
  const roles = deps.projectRights
    ? await deps.projectRights.supplement(baseRoles, user.id, task.projectId, tx)
    : baseRoles;
  const accessOpts =
    typeof deps.projectRights?.accessOptions === 'function'
      ? await deps.projectRights.accessOptions(user, task, undefined, tx)
      : buildTaskAccessOptions(task);
  const access = taskAccess(roles, user.permissions, accessOpts);
  return { task, access };
}

/**
 * Валидирует `attachmentIds` при `PATCH /tasks/:id/results/:resultId`:
 * гарантирует, что каждый UUID действительно принадлежит одному из `existingMessageIds` этой задачи.
 */
export async function validateResultUpdateAttachments(
  taskId: string,
  userId: string,
  existingMessageIds: readonly string[],
  attachmentIds: readonly string[],
  messages: ChatMessageAccess,
  tx: TransactionClient,
): Promise<void> {
  if (attachmentIds.length === 0) return;
  if (existingMessageIds.length === 0) {
    throw DomainException.notFound('Attachment not found');
  }
  const snaps = await messages.taskMessages(taskId, existingMessageIds, userId, tx);
  const allowed = new Set(snaps.flatMap((snap) => snap.attachmentIds));
  if (attachmentIds.some((id) => !allowed.has(id))) {
    throw DomainException.notFound('Attachment not found');
  }
}

/**
 * Синхронизирует проекцию `press_entries.result` после правки или удаления актуального итога (#965, #1848).
 */
export async function syncPressLatestResult(
  tx: TransactionClient,
  taskId: string,
  actorId: string,
  current: {
    text: string;
    messageIds: unknown;
    attachmentIds: unknown;
    fileIds?: unknown;
  } | null,
  deps: {
    press: WorkflowPress;
    messages: ChatMessageAccess;
    attachments?: TaskAttachmentsRepository;
  },
): Promise<void> {
  if (!current) {
    await deps.press.syncResult(tx, 'task', taskId, actorId, {
      text: '',
      messageIds: [],
      attachmentIds: [],
      fileCount: 0,
      minutes: null,
      date: null,
    });
    return;
  }
  const messageIds = jsonUuidList(current.messageIds);
  const attachmentIds = jsonUuidList(current.attachmentIds);
  const fileIds = extractDirectResultFileIds(current);
  const [snaps, fileCount] = await Promise.all([
    messageIds.length > 0
      ? deps.messages.taskMessages(taskId, messageIds, actorId, tx)
      : Promise.resolve([]),
    countTotalResultFiles(taskId, messageIds, attachmentIds, fileIds, deps, tx),
  ]);
  const syncText = current.text.trim() || stripRichTextToPlain(snaps[0]?.excerpt ?? '').trim();
  await deps.press.syncResult(tx, 'task', taskId, actorId, {
    text: syncText,
    messageIds,
    attachmentIds,
    fileCount,
    minutes: null,
    date: null,
  });
}

/** Выполняет транзакцию создания нового итога задачи под `FOR UPDATE tasks` (#1848). */
export async function executeResultAddTx(
  tx: TransactionClient,
  params: {
    taskId: string;
    user: AuthUser;
    fallbackRow: ResultEventTaskLike;
    body: TaskResultCreateBody;
  },
  deps: {
    tasksRepo?: TasksRepository;
    projects?: ProjectReader;
    projectRights?: TaskProjectRights;
    messages: ChatMessageAccess;
    attachments?: TaskAttachmentsRepository;
    revisions: ResultRevisions;
    press: WorkflowPress;
    files: ResultFilesHydrationDeps;
  },
) {
  const { task, access } = await loadLockedTaskForResult(
    tx,
    params.taskId,
    params.user,
    params.fallbackRow,
    deps,
  );
  if (!access.canCheck) {
    throw DomainException.forbidden('Result change not allowed');
  }
  const { text, messageIds, attachmentIds, fileIds } = prepareResultCreate(
    params.body,
    task.systemState,
  );
  const snaps = await validateResultCreateLinks(
    params.taskId,
    params.user.id,
    { messageIds, attachmentIds, fileIds },
    { messages: deps.messages, attachments: deps.attachments },
    tx,
  );
  const filesMap = await hydrateTaskResultFiles(
    params.taskId,
    [{ messageIds, attachmentIds, fileIds }],
    deps.files,
    tx,
  );
  const directFiles = resolveFilesForResult({ messageIds, attachmentIds, fileIds }, filesMap);
  const filesMeta = toSystemResultFiles(directFiles);
  const created = await deps.revisions.create(
    tx,
    params.user.id,
    task,
    { text, messageIds, attachmentIds, fileIds },
    snaps,
    filesMeta.length > 0 ? { filesMeta } : undefined,
  );
  const syncText = text.trim() || stripRichTextToPlain(snaps[0]?.excerpt ?? '').trim();
  await deps.press.syncResult(tx, 'task', params.taskId, params.user.id, {
    text: syncText,
    messageIds,
    attachmentIds,
    fileCount: created.fileCount,
    minutes: null,
    date: null,
  });
  return {
    created,
    hydratedFiles: directFiles,
    messageIds,
    attachmentIds,
    fileIds,
    closed: isFinalState(task.systemState),
  };
}

/** Выполняет транзакцию мягкого удаления итога под `FOR UPDATE tasks` (#1848). */
export async function executeResultRemoveTx(
  tx: TransactionClient,
  params: { taskId: string; resultId: string; user: AuthUser; fallbackRow: ResultEventTaskLike },
  deps: {
    repo: ResultsRepository;
    tasksRepo?: TasksRepository;
    projects?: ProjectReader;
    projectRights?: TaskProjectRights;
    messages: ChatMessageAccess;
    attachments?: TaskAttachmentsRepository;
    press: WorkflowPress;
    eventBus?: EventBus;
    files: ResultFilesHydrationDeps;
  },
) {
  const { task, access } = await loadLockedTaskForResult(
    tx,
    params.taskId,
    params.user,
    params.fallbackRow,
    deps,
  );
  const existing = await loadModifiableResult(
    params.taskId,
    params.resultId,
    access,
    params.user.id,
    deps.repo,
    tx,
    'Result delete not allowed',
  );
  const existingDirectFileIds = extractDirectResultFileIds(existing);
  if (existingDirectFileIds.length > 0 && isFinalState(task.systemState)) {
    throw new DomainException(ErrorCode.TASK_CLOSED_ATTACHMENTS, 'Task is closed');
  }
  const authorCurrentBefore =
    typeof deps.repo.findCurrentByAuthor === 'function'
      ? await deps.repo.findCurrentByAuthor(params.taskId, existing.authorId, tx)
      : await deps.repo.findCurrent(params.taskId, tx);
  const wasAuthorCurrent = authorCurrentBefore?.id === existing.id;
  await deps.repo.softDelete(tx, existing.id);
  const trashCandidates = await finishResultMutation(
    tx,
    {
      eventType: TASK_EVENTS.RESULT_DELETED,
      task,
      resultId: existing.id,
      actorId: params.user.id,
      removedFileIds: existingDirectFileIds,
    },
    deps,
  );
  const [current, resultsCount, authorCurrentAfter] = await Promise.all([
    deps.repo.findCurrent(params.taskId, tx),
    deps.repo.countByTask(params.taskId, tx),
    wasAuthorCurrent
      ? typeof deps.repo.findCurrentByAuthor === 'function'
        ? deps.repo.findCurrentByAuthor(params.taskId, existing.authorId, tx)
        : deps.repo.findCurrent(params.taskId, tx)
      : Promise.resolve(null),
  ]);
  if (wasAuthorCurrent) {
    await syncPressLatestResult(tx, params.taskId, existing.authorId, authorCurrentAfter, deps);
  }
  const filesMap = current
    ? await hydrateTaskResultFiles(params.taskId, [current], deps.files, tx)
    : new Map();
  return {
    current,
    resultsCount,
    filesMap,
    access,
    isClosed: isFinalState(task.systemState),
    trashCandidates,
  };
}
