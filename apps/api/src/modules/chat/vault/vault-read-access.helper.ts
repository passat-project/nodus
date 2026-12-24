import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import {
  checkProjectFeedAccess,
  type ProjectFeedViewerActor,
} from '../conversations/project-feed-access.helper.js';
import { canViewTaskConversation } from '../messages/task-conversation-access.helper.js';

/** Зависимости проверки read-доступа к витрине и медиа-галерее беседы. */
export interface VaultReadAccessDeps {
  conversations: Pick<
    ConversationsRepository,
    'findMembership' | 'findTaskId' | 'findTypeAndPermissions'
  >;
  taskChat?: TaskChatReader;
  projectChat?: ProjectChatReader;
  letterChat?: LetterChatReader;
}

/**
 * Проверяет право чтения вложений и медиа беседы (I8, #1465), полностью
 * совпадая с правилами `MessagesService.list`:
 * 1. Участник беседы (`findMembership`) — полный доступ, включая пересылку (`canForward: true`).
 * 2. Решающий задачи (#433) или читатель общей «Ленты» проекта (#456) — чтение без пересылки (`canForward: false`).
 * 3. Все остальные — `404` без раскрытия существования беседы.
 */
export async function resolveVaultReadAccess(
  deps: VaultReadAccessDeps,
  actorOrUserId: string | ProjectFeedViewerActor,
  conversationId: string,
): Promise<{ canForward: boolean }> {
  const actor =
    typeof actorOrUserId === 'string'
      ? { id: actorOrUserId, permissions: [] as readonly string[] }
      : actorOrUserId;
  const membership = await deps.conversations.findMembership(conversationId, actor.id);
  if (membership) {
    // Синхронная проверка видимости задачи для бесед `type === 'task'` (#1714).
    if (
      !(await canViewTaskConversation(deps.conversations, deps.taskChat, conversationId, actor))
    ) {
      throw DomainException.notFound('Conversation not found');
    }
    return { canForward: true };
  }

  const taskId = await deps.conversations.findTaskId?.(conversationId);
  if (taskId != null && deps.taskChat && (await deps.taskChat.isDecider(taskId, actor.id))) {
    return { canForward: false };
  }

  const feedAccess = await checkProjectFeedAccess(
    {
      conversations: deps.conversations,
      projects: deps.projectChat,
      taskChat: deps.taskChat,
      letterChat: deps.letterChat,
    },
    conversationId,
    actor,
  );
  if (feedAccess.allowed) return { canForward: false };

  throw DomainException.notFound('Conversation not found');
}
