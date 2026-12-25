import type { QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  ChatMessageReadPayload,
  ConversationListItem,
  Paginated,
} from '@nodus/contracts';

import { registerSessionReset } from '../session-reset.js';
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

/** Время жизни буфера недавних квитанций (мс, #1638, #1880): переживает и
 *  подтверждение `seq: 0`, и полёт параллельного `GET /messages`. */
const RECENT_READ_TTL_MS = 15_000;
/** Максимум буферизованных квитанций на одну беседу (защита от роста памяти). */
const MAX_PENDING_READS_PER_CONV = 32;
/** Максимум отслеживаемых бесед в буфере недавних квитанций (защита от роста Map). */
const MAX_PENDING_READ_CONVS = 64;

interface BufferedReadEntry extends ReadReceiptBatchEntry {
  /** Момент локального применения квитанции (`Date.now`) для защиты летящего `GET /messages` (#1880). */
  recordedAt: number;
  expiresAt: number;
}

/** Буфер недавних квитанций беседы: закрывает гонку `seq: 0` (#1638) и откат
 *  локальных WS-галочек устаревшим ответом `GET /messages` (#1880). */
let pendingReadsByClient = new WeakMap<QueryClient, Map<string, BufferedReadEntry[]>>();

// При выходе из аккаунта сбрасываем весь буфер, чтобы квитанции прошлой сессии не текли в новую.
registerSessionReset(() => {
  pendingReadsByClient = new WeakMap();
});

/** Сохраняет квитанции в короткий буфер беседы, чтобы применить их после замены
 *  `temp` на серверный DTO (#1638) и поверх устаревшего ответа `GET /messages` (#1880). */
function bufferRecentReads(
  queryClient: QueryClient,
  conversationId: string,
  entries: readonly ReadReceiptBatchEntry[],
): void {
  const now = Date.now();
  let byConv = pendingReadsByClient.get(queryClient);
  if (!byConv) {
    byConv = new Map();
    pendingReadsByClient.set(queryClient, byConv);
  }
  // Вычищаем протухшие ключи всех бесед, чтобы долгоживущий синглтон queryClient не копил мусор.
  for (const [convKey, list] of byConv) {
    if (convKey !== conversationId && list.every((e) => e.expiresAt <= now)) {
      byConv.delete(convKey);
    }
  }
  const active = (byConv.get(conversationId) ?? []).filter((e) => e.expiresAt > now);
  for (const entry of entries) {
    const keyUser = entry.payload.userId;
    const keyThread = entry.payload.threadRootId ?? null;
    const idx = active.findIndex(
      (e) => e.payload.userId === keyUser && (e.payload.threadRootId ?? null) === keyThread,
    );
    const next: BufferedReadEntry = {
      ...entry,
      recordedAt: now,
      expiresAt: now + RECENT_READ_TTL_MS,
    };
    if (idx >= 0) {
      if (entry.payload.upToSeq >= active[idx]!.payload.upToSeq) active[idx] = next;
    } else {
      active.push(next);
    }
  }
  // Перезаписываем ключ в конец Map (LRU-порядок) и ограничиваем общее число бесед.
  byConv.delete(conversationId);
  byConv.set(conversationId, active.slice(-MAX_PENDING_READS_PER_CONV));
  while (byConv.size > MAX_PENDING_READ_CONVS) {
    const oldestKey = byConv.keys().next().value;
    if (oldestKey === undefined) break;
    byConv.delete(oldestKey);
  }
}

/**
 * Применяет буферизованные квитанции к только что подтверждённому сообщению (#1638):
 * закрывает гонку, когда чужое `chat.message_read` прилетело раньше замены темпа (`seq: 0`).
 */
export function applyBufferedReadsToMessage(
  queryClient: QueryClient,
  conversationId: string,
  message: ChatMessage,
  meId: string | null,
  isDirect: boolean,
): ChatMessage {
  const byConv = pendingReadsByClient.get(queryClient);
  const list = byConv?.get(conversationId);
  if (!list || list.length === 0) return message;
  const now = Date.now();
  const fresh = list.filter((entry) => entry.expiresAt > now);
  if (fresh.length === 0) {
    byConv!.delete(conversationId);
    return message;
  }
  if (fresh.length !== list.length) byConv!.set(conversationId, fresh);
  return applyReadBatchToMessage(message, fresh, meId, isDirect);
}

/**
 * Накатывает поверх ответа `GET /messages` локальные квитанции (`chat.message_read`
 * и свой `POST /read`), пришедшие ПОСЛЕ старта запроса (`recordedAt >= sinceMs`, #1880).
 * Исключённые участники уже вычищены `pruneRemovedReader`, а осознанные правки
 * с колокольчиком (`editNotifiedAt`) отсекаются внутри `applyReadBatchToMessage`.
 */
export function reapplyRecentReadsSince(
  queryClient: QueryClient,
  conversationId: string,
  messages: readonly ChatMessage[],
  sinceMs: number,
  meId: string | null,
  isDirect: boolean,
): ChatMessage[] {
  const byConv = pendingReadsByClient.get(queryClient);
  const list = byConv?.get(conversationId);
  if (!list || list.length === 0 || messages.length === 0) return messages as ChatMessage[];
  const now = Date.now();
  const fresh = list.filter((entry) => entry.expiresAt > now);
  if (fresh.length === 0) {
    byConv!.delete(conversationId);
    return messages as ChatMessage[];
  }
  if (fresh.length !== list.length) byConv!.set(conversationId, fresh);
  const duringFetch = fresh.filter((entry) => entry.recordedAt >= sinceMs);
  if (duringFetch.length === 0) return messages as ChatMessage[];
  let changed = false;
  const next = messages.map((m) => {
    const updated = applyReadBatchToMessage(m, duringFetch, meId, isDirect);
    if (updated !== m) changed = true;
    return updated;
  });
  return changed ? next : (messages as ChatMessage[]);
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
  // Всегда фиксируем недавние квитанции в буфере (#1638, #1880): закрывает и
  // гонку `seq: 0`, и откат локальных WS-галочек устаревшим ответом `GET /messages`.
  bufferRecentReads(queryClient, conversationId, entries);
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
  const byConv = pendingReadsByClient.get(queryClient);
  const buffered = byConv?.get(conversationId);
  if (buffered) {
    const kept = buffered.filter((entry) => entry.payload.userId !== removedUserId);
    if (kept.length === 0) byConv!.delete(conversationId);
    else byConv!.set(conversationId, kept);
  }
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
