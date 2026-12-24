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

/** Извлекает `taskId`, только если беседа имеет тип `task`. */
async function resolveTaskIdForConversation(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions' | 'findTaskId'>>,
  conversationId: string,
): Promise<string | null> {
  if (typeof conversations.findTypeAndPermissions === 'function') {
    const conv = await conversations.findTypeAndPermissions(conversationId);
    return conv?.type === 'task' ? conv.taskId : null;
  }
  if (typeof conversations.findTaskId === 'function') {
    return conversations.findTaskId(conversationId);
  }
  return null;
}

/**
 * Синхронная проверка видимости задачи для беседы `type === 'task'` через `TASK_CHAT_READER` (#1714).
 *
 * Закрывает временное окно до синхронизации состава `conversation_members` через outbox:
 * если беседа привязана к задаче (`type === 'task'` и `taskId !== null`), а порт `taskChat`
 * инжектирован и возвращает `false`, операция отклоняется с 404.
 *
 * ВАЖНО: вызывать строго ДО `txRunner.run(...)` — реализация `taskChat` читает
 * видимость через основной пул Prisma вне переданного `tx`.
 */
export async function canViewTaskConversation(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions' | 'findTaskId'>>,
  taskChat: Partial<Pick<TaskChatReader, 'canView' | 'canViewMany'>> | undefined,
  conversationId: string,
  actorOrUserId: string | TaskChatActor,
): Promise<boolean> {
  const hasCanView = typeof taskChat?.canView === 'function';
  const hasCanViewMany = typeof taskChat?.canViewMany === 'function';
  if (!hasCanView && !hasCanViewMany) return true;
  const taskId = await resolveTaskIdForConversation(conversations, conversationId);
  if (!taskId) return true;
  const actor = normalizeTaskChatActor(actorOrUserId);
  if (hasCanView) return taskChat.canView!(taskId, actor);
  return (await taskChat.canViewMany!([taskId], actor)).has(taskId);
}

/**
 * Требует актуального права просмотра задачи для беседы `type === 'task'`;
 * при отказе `taskChat` выбрасывает 404 (`Conversation not found`).
 */
export async function assertTaskConversationAccess(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions' | 'findTaskId'>>,
  taskChat: Partial<Pick<TaskChatReader, 'canView' | 'canViewMany'>> | undefined,
  conversationId: string,
  actorOrUserId: string | TaskChatActor,
): Promise<void> {
  if (!(await canViewTaskConversation(conversations, taskChat, conversationId, actorOrUserId))) {
    throw DomainException.notFound('Conversation not found');
  }
}

/**
 * Проверяет доступ ко всем уникальным беседам из списка (например, источник и цель пересылки),
 * используя батчевый `canViewMany` при его наличии.
 */
export async function assertTaskConversationsAccess(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions' | 'findTaskId'>>,
  taskChat: Partial<Pick<TaskChatReader, 'canView' | 'canViewMany'>> | undefined,
  conversationIds: readonly string[],
  actorOrUserId: string | TaskChatActor,
): Promise<void> {
  const hasCanViewMany = typeof taskChat?.canViewMany === 'function';
  const hasCanView = typeof taskChat?.canView === 'function';
  if (!hasCanViewMany && !hasCanView) return;
  const uniqueConvIds = [...new Set(conversationIds)];
  if (uniqueConvIds.length === 0) return;

  const resolvedTaskIds = await Promise.all(
    uniqueConvIds.map((id) => resolveTaskIdForConversation(conversations, id)),
  );
  const uniqueTaskIds = [
    ...new Set(resolvedTaskIds.filter((taskId): taskId is string => taskId !== null)),
  ];
  if (uniqueTaskIds.length === 0) return;

  const actor = normalizeTaskChatActor(actorOrUserId);
  if (hasCanViewMany) {
    const visible = await taskChat.canViewMany!(uniqueTaskIds, actor);
    if (uniqueTaskIds.some((taskId) => !visible.has(taskId))) {
      throw DomainException.notFound('Conversation not found');
    }
    return;
  }

  const results = await Promise.all(
    uniqueTaskIds.map((taskId) => taskChat.canView!(taskId, actor)),
  );
  if (results.some((ok) => !ok)) {
    throw DomainException.notFound('Conversation not found');
  }
}
