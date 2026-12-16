import type { QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  ChatMessageReadPayload,
  ConversationListItem,
  Paginated,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { isSystemLogKind } from './system-log-collapse.js';

export type ReadReceiptPatchPayload = Pick<
  ChatMessageReadPayload,
  'userId' | 'upToSeq' | 'readAt' | 'threadRootId'
>;

export interface ReadReceiptBatchEntry {
  payload: ReadReceiptPatchPayload;
  reader: ConversationListItem['membersPreview'][number];
}

/** Проверяет, есть ли в кэше TanStack Query хотя бы одно непустое окно сообщений беседы. */
export function hasCachedMessages(queryClient: QueryClient, conversationId: string): boolean {
  if (typeof queryClient.getQueriesData !== 'function') return false;
  return queryClient
    .getQueriesData<Paginated<ChatMessage>>({ queryKey: chatKeys.messages(conversationId) })
    .some(([, data]) => Boolean(data));
}

/**
 * Применяет квитанцию `chat.message_read` к одному сообщению в кэше ленты/треда
 * (#1026, #1516, #1569). В личном чате (`isDirect: true`) обновляются только
 * свои сообщения; в групповых беседах (`isDirect: false`) `readBy` обновляется
 * для любых живых несистемных сообщений (кроме случаев, когда читатель сам
 * является автором сообщения), а `readAt` — только для своих.
 */
export function applyReadToMessage(
  m: ChatMessage,
  payload: ReadReceiptPatchPayload,
  meId: string | null,
  reader: ConversationListItem['membersPreview'][number],
  options?: { isDirect?: boolean },
): ChatMessage {
  return applyReadBatchToMessage(m, [{ payload, reader }], meId, options?.isDirect ?? false);
}

/** Применяет пачку квитанций `chat.message_read` к одному сообщению за один проход (O(1) проверка дублей). */
export function applyReadBatchToMessage(
  m: ChatMessage,
  entries: readonly ReadReceiptBatchEntry[],
  meId: string | null,
  isDirect: boolean,
): ChatMessage {
  if (entries.length === 0 || m.seq <= 0 || isSystemLogKind(m) || m.deletedAt !== null) return m;
  const isOwn = m.author.id === meId;
  if (isDirect && !isOwn) return m;

  let existingIds: Set<string> | null = null;
  let added: ConversationListItem['membersPreview'][number][] | null = null;
  let nextReadAt = m.readAt;

  for (const { payload, reader } of entries) {
    const thread = payload.threadRootId ?? null;
    const inScope = thread === null ? m.threadRootId === null : m.threadRootId === thread;
    if (!inScope || m.author.id === payload.userId || m.seq > payload.upToSeq) continue;
    // Тихая правка (`editNotifiedAt == null`) не отменяет прошлые квитанции (#1624).
    const editNotifiedAt = m.editNotifiedAt ?? null;
    if (editNotifiedAt !== null && payload.readAt < editNotifiedAt) continue;
    if (existingIds === null) existingIds = new Set(m.readBy.map((ref) => ref.id));
    if (existingIds.has(payload.userId)) continue;
    existingIds.add(payload.userId);
    if (added === null) added = [];
    added.push(reader);
    if (isOwn && (nextReadAt === null || payload.readAt < nextReadAt)) {
      nextReadAt = payload.readAt;
    }
  }
  if (added === null) return m;
  return { ...m, readBy: [...m.readBy, ...added], readAt: nextReadAt };
}

/** Локально применяет одиночную квитанцию прочтения ко всем кэшированным окнам беседы (#1569). */
export function patchMessagesReadBy(
  queryClient: QueryClient,
  conversationId: string,
  payload: ReadReceiptPatchPayload,
  meId: string | null,
  reader: ConversationListItem['membersPreview'][number],
  isDirect: boolean,
): boolean {
  return patchMessagesReadByBatch(
    queryClient,
    conversationId,
    [{ payload, reader }],
    meId,
    isDirect,
  );
}

/** Локально применяет пачку квитанций прочтения за один вызов `setQueriesData` (1 ререндер ленты, #1569). */
export function patchMessagesReadByBatch(
  queryClient: QueryClient,
  conversationId: string,
  entries: readonly ReadReceiptBatchEntry[],
  meId: string | null,
  isDirect: boolean,
): boolean {
  if (entries.length === 0) return false;
  let hasCache = false;
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(conversationId) },
    (old) => {
      if (!old) return old;
      hasCache = true;
      let hit = false;
      const items = old.items.map((m) => {
        const next = applyReadBatchToMessage(m, entries, meId, isDirect);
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
