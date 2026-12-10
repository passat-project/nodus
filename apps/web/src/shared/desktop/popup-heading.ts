import type { QueryClient } from '@tanstack/react-query';
import type { ConversationType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { conversationTitle } from '../chat/conversations.js';
import { withoutPatronymic } from '../lib/format.js';

/** Беседы «не лично мне»: попап называет место (#1080). */
const SHARED_TYPES: ReadonlySet<ConversationType> = new Set([
  'group',
  'project_channel',
  'project_chat',
  'project_node',
  'task',
  'letter',
]);

export interface PopupHeading {
  /** Заголовок попапа: автор (личная беседа) или название беседы. */
  title: string;
  /** Автор перед текстом сообщения; null — личная (автор уже в заголовке). */
  byline: string | null;
}

/**
 * Откуда сообщение (#1080) — правило Telegram Desktop и Slack: в личной
 * беседе заголовок — собеседник; в группе, канале, чате задачи или письма —
 * название беседы (как в списке бесед), автор — перед текстом; ответ в
 * обсуждении — «Обсуждение · <беседа>». Аватар попапа остаётся автора — кто
 * написал, видно сразу. Беседы нет в кэше списка — прежний вид (автор), без
 * лишних запросов: заголовок обязан прийти вместе с попапом.
 */
export function popupHeading(
  queryClient: QueryClient,
  source: { conversationId: string; threadRootId: string | null; authorName: string | null },
): PopupHeading {
  const author = source.authorName ? withoutPatronymic(source.authorName) : null;
  const conversation = cachedConversation(queryClient, source.conversationId);
  if (conversation && SHARED_TYPES.has(conversation.type)) {
    const chat = conversationTitle(conversation, useAuthStore.getState().user?.id ?? null);
    if (chat) {
      return {
        title: source.threadRootId ? ui.desktop.popupThreadTitle(chat) : chat,
        byline: author,
      };
    }
  }
  return { title: author ?? '', byline: null };
}
