import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ConversationListItem } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import {
  invalidateConversationLists,
  warmDirectConversationCache,
} from '../../../shared/chat/conversation-list-invalidation.js';

/**
 * Хук открытия личного чата из поиска людей и раскрытия скрытой беседы (#1589):
 * прогревает кэш карточки и списка ДО перехода маршрута, чтобы диалог
 * открывался в один кадр без мерцания, и снимает hidden только при необходимости.
 */
export function useOpenDirectChat({
  setQuery,
  setSearchFocused,
  onSelectConversation,
}: {
  setQuery: (q: string) => void;
  setSearchFocused: (focused: boolean) => void;
  onSelectConversation: (id: string, type?: string) => void;
}) {
  const queryClient = useQueryClient();
  const openingDirectRef = useRef(false);

  async function openDirectChat(userId: string): Promise<void> {
    if (openingDirectRef.current) return;
    openingDirectRef.current = true;
    try {
      const created = await api<ConversationListItem>(`/chat/conversations/direct/${userId}`, {
        method: 'POST',
      });
      if (created.hidden) {
        await api(`/chat/conversations/${created.id}`, {
          method: 'PATCH',
          body: { hidden: false },
        });
      }
      const ready = created.hidden ? { ...created, hidden: false } : created;
      warmDirectConversationCache(queryClient, ready);
      setQuery('');
      setSearchFocused(false);
      onSelectConversation(ready.id, ready.type);
      void invalidateConversationLists(queryClient);
    } catch {
      setQuery('');
      setSearchFocused(false);
    } finally {
      openingDirectRef.current = false;
    }
  }

  async function revealAndOpen(conversation: ConversationListItem): Promise<void> {
    try {
      await api(`/chat/conversations/${conversation.id}`, {
        method: 'PATCH',
        body: { hidden: false },
      });
      await invalidateConversationLists(queryClient);
    } finally {
      setQuery('');
      setSearchFocused(false);
      onSelectConversation(conversation.id, conversation.type);
    }
  }

  return { openDirectChat, revealAndOpen };
}
