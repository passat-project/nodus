import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import { normalizeTaskChatActor, type TaskChatActor } from './task-conversation-access.helper.js';

/** Типы бесед, чья видимость напрямую зависит от доступа к проекту (#2038). */
const PROJECT_CONVERSATION_TYPES = new Set(['project_chat', 'project_channel', 'project_node']);

/**
 * Синхронная проверка доступа к проектной беседе (`project_chat` / `project_channel` / `project_node`)
 * через свежий `PROJECT_CHAT_READER.canView` (#2038).
 *
 * Закрывает окно гонки (~250 мс поллера outbox) после удаления участника из закрытого проекта:
 * даже пока строка `conversation_members` ещё не удалена асинхронным `ProjectChatHandlers`,
 * чтение и отправка сообщений (включая треды) отклоняются с 404 без оракула.
 *
 * ВАЖНО: вызывать строго ДО `txRunner.run(...)` — реализация `projectChat.canView`
 * читает видимость через основной пул Prisma вне переданного `tx`.
 */
export async function canViewProjectConversation(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions'>>,
  projectChat: Partial<Pick<ProjectChatReader, 'canView'>> | undefined,
  conversationId: string,
  actorOrUserId: string | TaskChatActor,
  known?: { type: string; projectId: string | null },
): Promise<boolean> {
  const conv =
    known ??
    (typeof conversations.findTypeAndPermissions === 'function'
      ? await conversations.findTypeAndPermissions(conversationId)
      : null);
  if (!conv || !conv.projectId || !PROJECT_CONVERSATION_TYPES.has(conv.type)) return true;
  // Fail-closed (#2038): для проектных бесед отсутствие порта проекта закрывает доступ.
  if (typeof projectChat?.canView !== 'function') return false;
  const actor = normalizeTaskChatActor(actorOrUserId);
  return projectChat.canView(conv.projectId, actor);
}

/**
 * Требует актуального права просмотра проекта для проектной беседы;
 * при отказе `projectChat.canView` выбрасывает 404 (`Conversation not found`).
 */
export async function assertProjectConversationAccess(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions'>>,
  projectChat: Partial<Pick<ProjectChatReader, 'canView'>> | undefined,
  conversationId: string,
  actorOrUserId: string | TaskChatActor,
  known?: { type: string; projectId: string | null },
): Promise<void> {
  if (
    !(await canViewProjectConversation(
      conversations,
      projectChat,
      conversationId,
      actorOrUserId,
      known,
    ))
  ) {
    throw DomainException.notFound('Conversation not found');
  }
}

/** Проверяет доступ ко всем переданным беседам (для пересылки сообщений, #2038). */
export async function assertProjectConversationsAccess(
  conversations: Partial<Pick<ConversationsRepository, 'findTypeAndPermissions'>>,
  projectChat: Partial<Pick<ProjectChatReader, 'canView'>> | undefined,
  conversationIds: readonly string[],
  actorOrUserId: string | TaskChatActor,
): Promise<void> {
  const unique = [...new Set(conversationIds)];
  for (const id of unique) {
    await assertProjectConversationAccess(conversations, projectChat, id, actorOrUserId);
  }
}
