import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ConversationListItem } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';

/**
 * Реакция на выход или полное удаление открытой беседы из ПКМ-меню списка,
 * другой вкладки или через WS (#1687, #1688): `forgetRemovedConversation` кладёт
 * явный `null` в `conversationLookup(id)`.
 */
export function useRemovedConversationRedirect(
  conversationId: string | undefined,
  active: ConversationListItem | null | undefined,
  onConversationRemoved: (() => void) | undefined,
): void {
  const queryClient = useQueryClient();
  const id = conversationId || undefined;
  const removedLookupHit =
    id && !active ? queryClient.getQueryData(chatKeys.conversationLookup(id)) : undefined;
  useEffect(() => {
    if (id && !active && removedLookupHit === null) {
      onConversationRemoved?.();
    }
  }, [id, active, removedLookupHit, onConversationRemoved]);
}
