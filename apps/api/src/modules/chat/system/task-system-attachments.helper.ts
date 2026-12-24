import {
  systemFileRefSchema,
  type DomainEvent,
  type SystemFileRef,
  type TaskAttachmentAddedPayload,
  type TaskAttachmentRemovedPayload,
} from '@nodus/contracts';

import type { TaskChatService } from '../task-chat/task-chat.service.js';
import { truncateInline } from './system-field-labels.helper.js';
import type { SystemMessageService } from './system-message.service.js';

/** Зависимости для публикации системных строк файлов и результата задачи в чат (#495, #1848). */
export interface TaskAttachmentSystemDeps {
  taskChat: TaskChatService;
  systemMessages: SystemMessageService;
}

/** Обрабатывает `task.result_set` и публикует системную карточку результата с превью, файлами и ссылкой (#1848). */
export async function handleTaskResultSet(
  taskId: string,
  event: DomainEvent<Record<string, unknown>>,
  deps: TaskAttachmentSystemDeps,
): Promise<void> {
  if (!event.actorId) return;
  const raw = event.payload;
  if (raw.fromTransition === true) return;
  const conversationId = await deps.taskChat.sync(taskId, event.actorId);
  if (!conversationId) return;
  const files: SystemFileRef[] = [];
  if (Array.isArray(raw.files)) {
    for (const item of raw.files.slice(0, 20)) {
      const parsed = systemFileRefSchema.safeParse(item);
      if (parsed.success) files.push(parsed.data);
    }
  }
  const resultId = typeof raw.resultId === 'string' ? raw.resultId : undefined;
  const excerpt = typeof raw.excerpt === 'string' ? truncateInline(raw.excerpt, 240) : undefined;
  const targetMessageId = typeof raw.sourceMessageId === 'string' ? raw.sourceMessageId : undefined;
  await deps.systemMessages.post({
    conversationId,
    eventId: event.id,
    actorId: event.actorId,
    block: {
      kind: 'system',
      event: 'task_result_set',
      ...(resultId ? { resultId } : {}),
      ...(excerpt ? { excerpt } : {}),
      ...(targetMessageId ? { targetMessageId } : {}),
      ...(files.length > 0 ? { files } : {}),
    },
  });
}

/** Обрабатывает добавление файла в карточку задачи (тихое схлопывание пачки в 1 строку чата). */
export async function handleTaskAttachmentAdded(
  taskId: string,
  event: DomainEvent<TaskAttachmentAddedPayload>,
  deps: TaskAttachmentSystemDeps,
): Promise<void> {
  const p = event.payload;
  if (p.silent === true || !p.fileId || !p.name) return;
  const conversationId = await deps.taskChat.sync(taskId, event.actorId);
  if (!conversationId) return;
  await deps.systemMessages.upsertTaskFilesBatch({
    conversationId,
    taskId,
    eventId: event.id,
    actorId: event.actorId,
    batchId: p.batchId,
    file: { fileId: p.fileId, name: p.name, mime: p.mime, size: p.size },
  });
}

/** Обрабатывает удаление файла из карточки задачи (тихая строка удаления в чат). */
export async function handleTaskAttachmentRemoved(
  taskId: string,
  event: DomainEvent<TaskAttachmentRemovedPayload>,
  deps: TaskAttachmentSystemDeps,
): Promise<void> {
  const p = event.payload;
  if (p.silent === true || !p.fileId || !p.name) return;
  const conversationId = await deps.taskChat.sync(taskId, event.actorId);
  if (!conversationId) return;
  await deps.systemMessages.post({
    conversationId,
    eventId: event.id,
    actorId: event.actorId,
    block: {
      kind: 'system',
      event: 'task_files_changed',
      entity: 'task',
      action: 'removed',
      files: [{ fileId: p.fileId, name: p.name }],
    },
  });
}
