import { Permission } from '@nodus/contracts';
import { useQueryClient } from '@tanstack/react-query';

import { useAuthStore } from '../auth-store.js';
import { cachedConversation, useConversationById, useConversations } from './chat-queries.js';
import { canPostFeed } from './conversations.js';

/** Типы бесед, в которых разрешено модераторское удаление чужих сообщений (синхронно с `messages-delete.policy.ts`, #245, #456). */
const MODERATABLE_TYPES = new Set(['group', 'project_channel', 'project_chat', 'project_node']);

/**
 * #245, #456: видимость модераторского «Удалить» на ЧУЖИХ сообщениях — админ/
 * владелец беседы или глобальное право `chat.moderate` (модератор портала),
 * только группы, каналы, общие чаты проектов и чаты папок. Серверная истина —
 * та же политика в `MessagesService.deleteInternal` (I8); хук отвечает лишь за меню UI.
 */
export function useCanModerateMessages(conversationId: string): boolean {
  const permissions = useAuthStore((s) => s.user?.permissions);
  const conversations = useConversations();
  const fromList = conversations.data?.items.find((item) => item.id === conversationId);
  const fallback = useConversationById(fromList ? undefined : conversationId);
  const conversation = fromList ?? fallback;
  if (!conversation) return false;
  if (!MODERATABLE_TYPES.has(conversation.type)) return false;
  if (conversation.myRole === 'admin' || conversation.myRole === 'owner') return true;
  return (permissions ?? []).includes(Permission.CHAT_MODERATE);
}

/**
 * Видимость действий «Закрепить» и «Открепить» в беседе (#1711):
 * синхронно с серверной политикой `MessagePinsService.assertCanManagePins` (I8),
 * закреплять и откреплять могут только участники с правом публикации в беседе.
 * При переданном `explicitCanPin` не создаёт лишних подписок в кэше.
 */
export function useCanPinMessages(conversationId: string, explicitCanPin?: boolean): boolean {
  const queryClient = useQueryClient();
  if (explicitCanPin !== undefined) return explicitCanPin;
  const conversation = cachedConversation(queryClient, conversationId);
  if (!conversation) return true;
  return canPostFeed(conversation);
}
