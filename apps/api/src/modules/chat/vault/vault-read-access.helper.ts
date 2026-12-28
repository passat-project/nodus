import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { resolveConversationReadAccess } from '../conversations/conversation-read-access.helper.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import type { ProjectFeedViewerActor } from '../conversations/project-feed-access.helper.js';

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
 * Проверяет право чтения вложений и медиа беседы (I8, #1465, #1961), опираясь на
 * единый контур `resolveConversationReadAccess`:
 * 1. Участник беседы (`isMember: true`) — полный доступ, включая пересылку (`canForward: true`).
 * 2. Тихий зритель задачи (админ, руководитель/коллега отдела, открытый проект),
 *    решающий задачи (#433) или читатель «Ленты» проекта (#456) — чтение без пересылки (`canForward: false`).
 * 3. Все остальные — `404` без раскрытия существования беседы.
 */
export async function resolveVaultReadAccess(
  deps: VaultReadAccessDeps,
  actorOrUserId: string | ProjectFeedViewerActor,
  conversationId: string,
): Promise<{ canForward: boolean }> {
  const { isMember } = await resolveConversationReadAccess(
    {
      conversations: deps.conversations,
      projectChat: deps.projectChat,
      taskChat: deps.taskChat,
      letterChat: deps.letterChat,
    },
    actorOrUserId,
    conversationId,
  );
  return { canForward: isMember };
}
