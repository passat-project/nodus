import { DomainException } from '../../../core/errors/domain-exception.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';

/** Актор-пользователь для синхронной проверки видимости беседы задачи. */
export interface TaskChatActor {
  id: string;
  permissions: readonly string[];
}

/** Приводит строковый `userId` или объект актора к единому формату `{ id, permissions }`. */
export function normalizeTaskChatActor(actorOrUserId: string | TaskChatActor): TaskChatActor {
  return typeof actorOrUserId === 'string' ? { id: actorOrUserId, permissions: [] } : actorOrUserId;
}

/**
 * Синхронная проверка видимости задачи для беседы `type === 'task'` через `TASK_CHAT_READER.canView` (#1714).
 *
 * Закрывает временное окно до синхронизации состава `conversation_members` через outbox:
 * если беседа привязана к задаче (`type === 'task'` и `taskId !== null`), а порт `taskChat`
 * инжектирован и возвращает `false`, операция отклоняется с 404.
 *
 * ВАЖНО: вызывать строго ДО `txRunner.run(...)` — реализация `taskChat.canView` читает
 * видимость через основной пул Prisma вне переданного `tx`.
 */
export async function canViewTaskConversation(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions' | 'findTaskId'>>,
  taskChat: Partial<Pick<TaskChatReader, 'canView'>> | undefined,
  conversationId: string,
  actorOrUserId: string | TaskChatActor,
): Promise<boolean> {
  if (typeof taskChat?.canView !== 'function') return true;
  let taskId: string | null = null;
  if (typeof conversations.findTypeAndPermissions === 'function') {
    const conv = await conversations.findTypeAndPermissions(conversationId);
    taskId = conv?.type === 'task' ? conv.taskId : null;
  } else if (typeof conversations.findTaskId === 'function') {
    taskId = await conversations.findTaskId(conversationId);
  }
  if (!taskId) return true;
  return taskChat.canView(taskId, normalizeTaskChatActor(actorOrUserId));
}

/**
 * Требует актуального права просмотра задачи для беседы `type === 'task'`;
 * при отказе `taskChat.canView` выбрасывает 404 (`Conversation not found`).
 */
export async function assertTaskConversationAccess(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions' | 'findTaskId'>>,
  taskChat: Partial<Pick<TaskChatReader, 'canView'>> | undefined,
  conversationId: string,
  actorOrUserId: string | TaskChatActor,
): Promise<void> {
  if (!(await canViewTaskConversation(conversations, taskChat, conversationId, actorOrUserId))) {
    throw DomainException.notFound('Conversation not found');
  }
}

/**
 * Проверяет доступ ко всем уникальным беседам из списка (например, источник и цель пересылки).
 */
export async function assertTaskConversationsAccess(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions' | 'findTaskId'>>,
  taskChat: Partial<Pick<TaskChatReader, 'canView'>> | undefined,
  conversationIds: readonly string[],
  actorOrUserId: string | TaskChatActor,
): Promise<void> {
  if (typeof taskChat?.canView !== 'function') return;
  const actor = normalizeTaskChatActor(actorOrUserId);
  for (const id of new Set(conversationIds)) {
    await assertTaskConversationAccess(conversations, taskChat, id, actor);
  }
}
