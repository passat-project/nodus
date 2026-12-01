import type { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, Paginated } from '@nodus/contracts';

import { chatKeys } from '../chat-keys.js';

/**
 * Локальное применение `chat.voice_listened` (#1172): гасит точку «не прослушано»
 * у голосового сообщения в ленте и открытых тредах без рефетча.
 * Вынесено из `ws-apply.ts` (I5).
 */
export function applyVoiceListenedEvent(
  queryClient: QueryClient,
  payload: { conversationId: string; messageId: string },
): void {
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(payload.conversationId) },
    (old) => {
      if (!old) return old;
      let hit = false;
      const items = old.items.map((m) => {
        if (m.id !== payload.messageId) return m;
        let touched = false;
        const attachments = m.attachments.map((a) => {
          if (a.kind !== 'voice' || a.listened === true) return a;
          touched = true;
          return { ...a, listened: true };
        });
        if (!touched) return m;
        hit = true;
        return { ...m, attachments };
      });
      return hit ? { ...old, items } : old;
    },
  );
}
