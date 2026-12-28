import {
  ErrorCode,
  isFinalState,
  TASK_EVENTS,
  type TaskResultCreateBody,
  type TaskResultUpdateBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FileStorage } from '../../../core/ports/file-storage.port.js';
import type { ChatMessageAccess, ChatMessageSnapshot } from '../../chat/message-access.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import type { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { extractDirectResultFileIds, jsonUuidList } from './result-files.helper.js';
import type { ResultsRepository } from './results.repository.js';

/** Строка задачи, достаточная для публикации событий правки/удаления итога и расчёта прав. */
export interface ResultEventTaskLike {
  id: string;
  number: number;
  projectId: string | null;
  systemState: string;
  confidential?: boolean;
  typeId?: string | null;
  creatorId: string;
  assigneeId: string;
  participants: readonly { userId: string; role: string }[];
}

/** Валидирует и нормализует payload создания итога задачи (#1848). */
export function prepareResultCreate(
  body: TaskResultCreateBody,
  systemState: string,
): { text: string; messageIds: string[]; attachmentIds: string[]; fileIds: string[] } {
  const messageIds = [...new Set(body.messageIds ?? [])];
  const attachmentIds = [...new Set(body.attachmentIds ?? [])];
  const fileIds = [...new Set(body.fileIds ?? [])];
  if (body.text.trim().length === 0 && messageIds.length === 0 && fileIds.length === 0) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Result cannot be empty');
  }
  if (fileIds.length > 0 && isFinalState(systemState)) {
    throw new DomainException(ErrorCode.TASK_CLOSED_ATTACHMENTS, 'Task is closed');
  }
  return { text: body.text, messageIds, attachmentIds, fileIds };
}

/** Проверяет, что сообщения, их вложения и прямые файлы принадлежат задаче и доступны актору. */
export async function validateResultCreateLinks(
  taskId: string,
  userId: string,
  links: { messageIds: string[]; attachmentIds: string[]; fileIds: string[] },
  deps: { messages: ChatMessageAccess; attachments?: TaskAttachmentsRepository },
  tx: TransactionClient,
): Promise<ChatMessageSnapshot[]> {
  const snaps = await deps.messages.taskMessages(taskId, links.messageIds, userId, tx);
  if (snaps.length !== links.messageIds.length) {
    throw DomainException.notFound('Message not found');
  }
  const allowed = new Set(snaps.flatMap((snap) => snap.attachmentIds));
  if (links.attachmentIds.some((id) => !allowed.has(id))) {
    throw DomainException.notFound('Attachment not found');
  }
  if (links.fileIds.length > 0) {
    await assertTaskResultFilesExist(taskId, links.fileIds, deps.attachments, tx);
  }
  return snaps;
}

/** Загружает живую запись итога под замком и проверяет права редактирования/удаления. */
export async function loadModifiableResult(
  taskId: string,
  resultId: string,
  access: { canEdit: boolean; canCheck: boolean },
  userId: string,
  repo: ResultsRepository,
  tx: TransactionClient,
  forbiddenMessage: string,
) {
  const existing = await repo.findById(taskId, resultId, tx);
  if (!existing) throw DomainException.notFound('Result not found');
  if (!canModifyTaskResult(access, existing.authorId, userId)) {
    throw DomainException.forbidden(forbiddenMessage);
  }
  return existing;
}

/** План изменения записи итога после валидации содержимого и набора файлов (#1848). */
export interface PreparedResultUpdate {
  patch: { text?: string; fileIds?: string[]; attachmentIds?: string[] };
  addedFileIds: string[];
  removedFileIds: string[];
  existingMessageIds: string[];
  validateAttachmentIds: string[];
}

/** Сравнивает два набора идентификаторов без учёта порядка. */
function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((id) => setB.has(id));
}

/**
 * Вычисляет и валидирует diff полей при редактировании итога:
 * - запрещает пустой итог (без текста, сообщений и файлов);
 * - запрещает любое изменение набора файлов или `attachmentIds` у закрытой задачи (`TASK_CLOSED_ATTACHMENTS`);
 * - запрещает мутацию `attachmentIds` для итогов без `messageIds` (их файлы управляются строго через `fileIds`);
 * - для мигрированных Bitrix24 итогов без `messageIds` очищает legacy `attachmentIds` при правке `fileIds`.
 */
export function prepareResultUpdate(
  existing: { text: string; messageIds: unknown; attachmentIds: unknown; fileIds?: unknown },
  body: TaskResultUpdateBody,
  systemState: string,
): PreparedResultUpdate {
  const prevFileIds = extractDirectResultFileIds(existing);
  const existingMessageIds = jsonUuidList(existing.messageIds);
  const existingAttachmentIds = jsonUuidList(existing.attachmentIds);
  const nextText = body.text !== undefined ? body.text : existing.text;
  const nextFileIds = body.fileIds !== undefined ? [...new Set(body.fileIds)] : prevFileIds;
  const nextAttachmentIds =
    body.attachmentIds !== undefined ? [...new Set(body.attachmentIds)] : existingAttachmentIds;

  if (body.attachmentIds !== undefined && existingMessageIds.length === 0) {
    if (
      isFinalState(systemState) &&
      (nextAttachmentIds.length > 0 || existingAttachmentIds.length > 0)
    ) {
      throw new DomainException(ErrorCode.TASK_CLOSED_ATTACHMENTS, 'Task is closed');
    }
    if (nextAttachmentIds.length > 0) {
      throw DomainException.notFound('Attachment not found');
    }
    if (existingAttachmentIds.length > 0) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Use fileIds to edit direct result files',
      );
    }
  }

  if (nextText.trim().length === 0 && existingMessageIds.length === 0 && nextFileIds.length === 0) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Result cannot be empty');
  }

  const addedFileIds = nextFileIds.filter((id) => !prevFileIds.includes(id));
  const removedFileIds = prevFileIds.filter((id) => !nextFileIds.includes(id));
  const attachmentIdsChanged =
    body.attachmentIds !== undefined && !sameIdSet(existingAttachmentIds, nextAttachmentIds);
  if (
    (addedFileIds.length > 0 || removedFileIds.length > 0 || attachmentIdsChanged) &&
    isFinalState(systemState)
  ) {
    throw new DomainException(ErrorCode.TASK_CLOSED_ATTACHMENTS, 'Task is closed');
  }

  // Если редактируется мигрированный итог Bitrix24 (без `messageIds`, со старыми ID в `attachmentIds`),
  // при явном обновлении `fileIds` очищаем `attachmentIds`, иначе fallback `extractDirectResultFileIds`
  // воскресит удалённые файлы при следующем чтении.
  const clearLegacyMigrationAttachmentIds =
    body.fileIds !== undefined &&
    body.attachmentIds === undefined &&
    existingMessageIds.length === 0 &&
    existingAttachmentIds.length > 0;

  return {
    patch: {
      ...(body.text !== undefined ? { text: nextText } : {}),
      ...(body.fileIds !== undefined ? { fileIds: nextFileIds } : {}),
      ...(body.attachmentIds !== undefined
        ? { attachmentIds: nextAttachmentIds }
        : clearLegacyMigrationAttachmentIds
          ? { attachmentIds: [] }
          : {}),
    },
    addedFileIds,
    removedFileIds,
    existingMessageIds,
    validateAttachmentIds: body.attachmentIds !== undefined ? nextAttachmentIds : [],
  };
}

/**
 * Открепляет прямые файлы результата (`scope = 'result'`), которые больше не
 * используются ни в одном другом живом итоге этой задачи (#1848).
 */
export async function detachUnusedResultFiles(
  taskId: string,
  excludeResultId: string,
  removedFileIds: readonly string[],
  deps: { repo: ResultsRepository; attachments?: TaskAttachmentsRepository },
  tx: TransactionClient,
): Promise<string[]> {
  if (removedFileIds.length === 0 || !deps.attachments) return [];
  const stillUsed = await deps.repo.findReferencedFileIds(taskId, tx, excludeResultId);
  const unused = removedFileIds.filter((id) => !stillUsed.has(id));
  if (unused.length === 0) return [];
  return deps.attachments.detachResultFilesByFileIds(taskId, unused, tx);
}

/** Проверяет, что все переданные `fileIds` принадлежат живым вложениям указанной задачи (защита от IDOR). */
export async function assertTaskResultFilesExist(
  taskId: string,
  fileIds: readonly string[],
  attachments: TaskAttachmentsRepository | undefined,
  tx: TransactionClient,
): Promise<void> {
  if (!attachments) throw DomainException.notFound('Attachment not found');
  const found = await attachments.findLiveByTaskAndFileIds(taskId, fileIds, tx);
  const foundIds = new Set(found.map((item) => item.fileId));
  if (fileIds.some((id) => !foundIds.has(id))) {
    throw DomainException.notFound('Attachment not found');
  }
}

/** Переводит откреплённые неиспользуемые файлы результата в 30-дневную корзину. */
export async function trashDetachedResultFiles(
  fileIds: readonly string[],
  userId: string,
  fileStorage?: FileStorage,
): Promise<void> {
  if (fileIds.length === 0 || !fileStorage?.trash) return;
  await fileStorage
    .trash([...fileIds], { deletedBy: userId, reason: 'attachment_detached' })
    .catch(() => undefined);
}

/** Проверяет право редактировать/удалять итог: `canEdit` задачи или автор при живом `canCheck`. */
export function canModifyTaskResult(
  access: { canEdit: boolean; canCheck: boolean },
  authorId: string,
  userId: string,
): boolean {
  return access.canEdit || (access.canCheck && authorId === userId);
}

/** Публикует `task.result_updated` / `task.result_deleted` с фильтрацией аудитории закрытого проекта (#1794, #1848). */
export async function emitResultChangeEvent(
  eventType: typeof TASK_EVENTS.RESULT_UPDATED | typeof TASK_EVENTS.RESULT_DELETED,
  task: ResultEventTaskLike,
  resultId: string,
  actorId: string,
  deps: { eventBus?: EventBus; projects?: ProjectReader },
  tx: TransactionClient,
  detachedFileIds: readonly string[] = [],
): Promise<void> {
  if (!deps.eventBus) return;
  const audience = await filterActiveTaskAudience(
    deps.projects,
    task,
    audienceIds(task, [actorId]),
    tx,
  );
  await deps.eventBus.emit(
    tx,
    eventType,
    {
      taskId: task.id,
      number: task.number,
      audience,
      resultId,
      ...(detachedFileIds.length > 0 ? { detachedFileIds: [...detachedFileIds] } : {}),
    },
    { actorId, aggregateType: 'task', aggregateId: task.id },
  );
}

/** Открепляет неиспользуемые файлы и публикует событие изменения/удаления итога в одной транзакции. */
export async function finishResultMutation(
  tx: TransactionClient,
  params: {
    eventType: typeof TASK_EVENTS.RESULT_UPDATED | typeof TASK_EVENTS.RESULT_DELETED;
    task: ResultEventTaskLike;
    resultId: string;
    actorId: string;
    removedFileIds: readonly string[];
  },
  deps: {
    repo: ResultsRepository;
    attachments?: TaskAttachmentsRepository;
    eventBus?: EventBus;
    projects?: ProjectReader;
  },
): Promise<string[]> {
  const detached = await detachUnusedResultFiles(
    params.task.id,
    params.resultId,
    params.removedFileIds,
    { repo: deps.repo, attachments: deps.attachments },
    tx,
  );
  await emitResultChangeEvent(
    params.eventType,
    params.task,
    params.resultId,
    params.actorId,
    { eventBus: deps.eventBus, projects: deps.projects },
    tx,
    detached,
  );
  return detached;
}
