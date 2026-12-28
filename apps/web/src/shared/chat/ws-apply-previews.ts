import type { QueryClient } from '@tanstack/react-query';
import type {
  ChatAttachmentPreviewReadyPayload,
  ChatLinkPreviewReadyPayload,
  ChatMessage,
  Paginated,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';

/**
 * Локальные патчи превью ссылок и миниатюр вложений по WS (#212, #221, #250).
 * Вынесены из `ws-apply.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Локальное применение `chat.link_preview_ready` (#212): патч linkPreview на месте без рефеча. */
export function applyLinkPreviewEvent(
  queryClient: QueryClient,
  payload: Pick<ChatLinkPreviewReadyPayload, 'conversationId' | 'messageId' | 'preview'>,
): void {
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(payload.conversationId) },
    (old) => {
      if (!old) return old;
      let hit = false;
      const items = old.items.map((m) => {
        if (m.id !== payload.messageId) return m;
        hit = true;
        return { ...m, linkPreview: payload.preview };
      });
      return hit ? { ...old, items } : old;
    },
  );
}

/** Локальное применение `chat.attachment_preview_ready` (#221, #250): патч миниатюры и метаданных. */
export function applyAttachmentPreviewEvent(
  queryClient: QueryClient,
  payload: Pick<
    ChatAttachmentPreviewReadyPayload,
    'conversationId' | 'attachmentId' | 'thumbnailUrl' | 'width' | 'height' | 'durationMs'
  >,
): void {
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(payload.conversationId) },
    (old) => {
      if (!old) return old;
      let hit = false;
      const items = old.items.map((m) => {
        let touched = false;
        const attachments = m.attachments.map((a) => {
          if (a.id !== payload.attachmentId) return a;
          touched = true;
          return {
            ...a,
            thumbnailUrl: payload.thumbnailUrl,
            ...(payload.width !== undefined ? { width: payload.width } : {}),
            ...(payload.height !== undefined ? { height: payload.height } : {}),
            ...(payload.durationMs !== undefined ? { durationMs: payload.durationMs } : {}),
          };
        });
        if (!touched) return m;
        hit = true;
        return { ...m, attachments };
      });
      return hit ? { ...old, items } : old;
    },
  );
}
