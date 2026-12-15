import type { QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  ChatMessageReadPayload,
  ConversationListItem,
  Paginated,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { isSystemLogKind } from './system-log-collapse.js';

/**
 * Применяет квитанцию `chat.message_read` к одному сообщению в кэше ленты/треда
 * (#1026, #1516, #1569). В личном чате (`isDirect: true`) обновляются только
 * свои сообщения; в групповых беседах (`isDirect: false`) `readBy` обновляется
 * для любых живых несистемных сообщений (кроме случаев, когда читатель сам
 * является автором сообщения), а `readAt` — только для своих.
 */
export function applyReadToMessage(
  m: ChatMessage,
  payload: Pick<ChatMessageReadPayload, 'userId' | 'upToSeq' | 'readAt' | 'threadRootId'>,
  meId: string | null,
  reader: ConversationListItem['membersPreview'][number],
  options?: { isDirect?: boolean },
): ChatMessage {
  const thread = payload.threadRootId ?? null;
  const inScope = thread === null ? m.threadRootId === null : m.threadRootId === thread;
  const staleEdit = m.editedAt !== null && payload.readAt < m.editedAt;
  const isOwn = m.author.id === meId;
  const allowReadBy = options?.isDirect ? isOwn : m.author.id !== payload.userId;
  if (
    !inScope ||
    m.seq <= 0 ||
    isSystemLogKind(m) ||
    !allowReadBy ||
    m.deletedAt !== null ||
    m.seq > payload.upToSeq ||
    staleEdit ||
    m.readBy.some((ref) => ref.id === payload.userId)
  ) {
    return m;
  }
  const readAt =
    isOwn && (m.readAt === null || payload.readAt < m.readAt) ? payload.readAt : m.readAt;
  return { ...m, readBy: [...m.readBy, reader], readAt };
}

/** Локально применяет квитанцию прочтения (чужую или свою в группе) ко всем
 *  кэшированным окнам сообщений беседы (лента + открытые треды, #1569). */
export function patchMessagesReadBy(
  queryClient: QueryClient,
  conversationId: string,
  payload: Pick<ChatMessageReadPayload, 'userId' | 'upToSeq' | 'readAt' | 'threadRootId'>,
  meId: string | null,
  reader: ConversationListItem['membersPreview'][number],
  isDirect: boolean,
): boolean {
  let hasCache = false;
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(conversationId) },
    (old) => {
      if (!old) return old;
      hasCache = true;
      let hit = false;
      const items = old.items.map((m) => {
        const next = applyReadToMessage(m, payload, meId, reader, { isDirect });
        if (next !== m) hit = true;
        return next;
      });
      return hit ? { ...old, items } : old;
    },
  );
  return hasCache;
}

/** Локально удаляет исключённого участника из `readBy` кэшированных сообщений
 *  ленты/тредов без лишнего рефетча `GET /messages` (#1051, #1516). */
export function pruneRemovedReader(
  queryClient: QueryClient,
  conversationId: string,
  removedUserId: string,
): void {
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(conversationId) },
    (old) => {
      if (!old) return old;
      let changed = false;
      const items = old.items.map((m) => {
        if (!m.readBy.some((ref) => ref.id === removedUserId)) return m;
        changed = true;
        const readBy = m.readBy.filter((ref) => ref.id !== removedUserId);
        return { ...m, readBy, readAt: readBy.length === 0 ? null : m.readAt };
      });
      return changed ? { ...old, items } : old;
    },
  );
}
