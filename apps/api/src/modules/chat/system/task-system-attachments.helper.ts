import type {
  DomainEvent,
  TaskAttachmentAddedPayload,
  TaskAttachmentRemovedPayload,
} from '@nodus/contracts';

import type { TaskChatService } from '../task-chat/task-chat.service.js';
import type { SystemMessageService } from './system-message.service.js';

/** Зависимости для публикации системных строк файлов задачи в чат (#495). */
export interface TaskAttachmentSystemDeps {
  taskChat: TaskChatService;
  systemMessages: SystemMessageService;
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
