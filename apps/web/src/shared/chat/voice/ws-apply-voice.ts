import type { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, Paginated } from '@nodus/contracts';

import { useAuthStore } from '../../auth-store.js';
import { chatKeys } from '../chat-keys.js';

/**
 * Нормализация личного флага `listened` у голосовых вложений при локальной
 * вставке broadcast-события `chat.message_sent` (#1172): сервер шлёт общий
 * payload с `listened: false`, поэтому для автора ставим `true`, для
 * остальных участников оставляем `false` (горит точка «не прослушано»).
 */
export function normalizeSentVoiceListened(
  message: ChatMessage,
  meId: string | null = useAuthStore.getState().user?.id ?? null,
): ChatMessage {
  if (!message.attachments.some((a) => a.kind === 'voice')) return message;
  const mine = meId !== null && message.author.id === meId;
  let changed = false;
  const attachments = message.attachments.map((a) => {
    if (a.kind !== 'voice' || a.listened === mine) return a;
    changed = true;
    return { ...a, listened: mine };
  });
  return changed ? { ...message, attachments } : message;
}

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
