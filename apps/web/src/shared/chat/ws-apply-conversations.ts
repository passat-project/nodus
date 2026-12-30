import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  isQuietUnreadSystemBlock,
  type ChatMessage,
  type ChatMessageReadPayload,
  type ConversationListItem,
  type Paginated,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { isConversationEffectivelyMuted } from './conversations.js';
import {
  cachedConversation,
  conversationRowKeys,
  isProjectConversationsKey,
} from './conversation-rows.js';
import { clearThreadUnwatched, isMessageDeleted } from './deleted-messages-state.js';
import { addIncomingUnreadToSummaries } from './read-receipt-summary.js';
import { isSystemLogKind } from './system-log-collapse.js';
import {
  invalidateActiveUnreadOnlyQueries,
  syncUnreadOnlyConversationCaches,
} from './unread-filter-cache.js';

/** Патчи списка бесед по read/sent-событиям и защита от гонки рефетча:
 *  чужие галки, синхронное обновление lastMessage и откат устаревших
 *  ответов списка (#771, #799, #1403). */

/** Единое обновление строки беседы во всех кэшах списка (общий, scoped-вкладки
 *  с поиском/фильтрами, поиск для пикеров и одиночные строки беседы). */
export function updateConversationCaches(
  queryClient: QueryClient,
  conversationId: string,
  mapRow: (conversation: ConversationListItem) => ConversationListItem,
): boolean {
  let found = false;
  const patchList = (items: ConversationListItem[]): ConversationListItem[] => {
    let changed = false;
    const next = items.map((item) => {
      if (item.id !== conversationId) return item;
      found = true;
      const updated = mapRow(item);
      if (updated !== item) changed = true;
      return updated;
    });
    return changed ? next : items;
  };

  queryClient.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), (old) => {
    if (!old) return old;
    const items = patchList(old.items);
    return items === old.items ? old : { ...old, items };
  });

  // Все scoped-вкладки (chats, tasks, letters, all) и списки задач/писем внутри пространств проектов (#1403, #1510).
  const patchInfinite = (old: InfiniteData<Paginated<ConversationListItem>> | undefined) => {
    if (!old) return old;
    let changed = false;
    const pages = old.pages.map((page) => {
      const items = patchList(page.items);
      if (items !== page.items) changed = true;
      return items === page.items ? page : { ...page, items };
    });
    return changed ? { ...old, pages } : old;
  };
  queryClient.setQueriesData<InfiniteData<Paginated<ConversationListItem>>>(
    { queryKey: [...chatKeys.conversations(), 'scope'] },
    patchInfinite,
  );
  queryClient.setQueriesData<InfiniteData<Paginated<ConversationListItem>>>(
    { predicate: (q) => isProjectConversationsKey(q.queryKey) },
    patchInfinite,
  );

  queryClient.setQueriesData<Paginated<ConversationListItem>>(
    { queryKey: [...chatKeys.conversations(), 'search'] },
    (old) => {
      if (!old) return old;
      const items = patchList(old.items);
      return items === old.items ? old : { ...old, items };
    },
  );

  for (const key of conversationRowKeys(queryClient, conversationId)) {
    queryClient.setQueryData<
      ConversationListItem | { conversation: ConversationListItem; node: unknown }
    >(key, (old) => {
      if (!old) return old;
      found = true;
      if ('conversation' in old && old.conversation) {
        const next = mapRow(old.conversation);
        return next === old.conversation ? old : { ...old, conversation: next };
      }
      return mapRow(old as ConversationListItem);
    });
  }
  return found;
}

/** Патч списка бесед после чужой квитанции (#799): у СВОЕГО последнего
 *  сообщения, покрытого upToSeq и ещё не прочитанного, выставляем readAt —
 *  галка в строке списка становится «прочитано» без рефетча. readAt — момент
 *  ПЕРВОГО прочитавшего (канон #102): уже заполненную метку не трогаем. */
export function patchConversationReadAt(
  queryClient: QueryClient,
  payload: Pick<ChatMessageReadPayload, 'conversationId' | 'upToSeq' | 'readAt' | 'threadRootId'>,
  meId: string | null,
): void {
  patchConversationReadAtBatch(queryClient, payload.conversationId, [payload], meId);
}

/**
 * Батч-обновление `lastMessage.readAt` в кэшах списка бесед (#799, #1569):
 * из всей коалесированной пачки корневых квитанций выбирает самый ранний
 * валидный `readAt` среди тех, кто покрыл `lastMessage.seq` после `editedAt`.
 */
export function patchConversationReadAtBatch(
  queryClient: QueryClient,
  conversationId: string,
  payloads: readonly Pick<ChatMessageReadPayload, 'upToSeq' | 'readAt' | 'threadRootId'>[],
  meId: string | null,
): void {
  if (payloads.length === 0) return;
  updateConversationCaches(queryClient, conversationId, (conversation) => {
    const last = conversation.lastMessage;
    if (
      last === null ||
      last.seq <= 0 ||
      isSystemLogKind(last) ||
      last.author.id !== meId ||
      last.deletedAt !== null ||
      last.readAt !== null
    ) {
      return conversation;
    }
    let earliest: string | null = null;
    const lastEditNotifiedAt = last.editNotifiedAt ?? null;
    const lastThreadId = last.threadRootId ?? null;
    for (const p of payloads) {
      if ((p.threadRootId ?? null) !== lastThreadId) continue;
      if (last.seq > p.upToSeq) continue;
      // Тихая правка не отбрасывает квитанцию прочтения последнего сообщения (#1624).
      if (lastEditNotifiedAt !== null && p.readAt < lastEditNotifiedAt) continue;
      if (earliest === null || p.readAt < earliest) earliest = p.readAt;
    }
    return earliest === null
      ? conversation
      : { ...conversation, lastMessage: { ...last, readAt: earliest } };
  });
}

/**
 * Определяет бакет непрочитанного для корневого чужого сообщения строго по
 * правилам серверного `UNREAD_BUCKETS_LATERAL` (#456, #1431).
 * Возвращает `null`, если автор цитаты неизвестен (`replyToId !== null`, но
 * `reply.author === null`) — в таком случае нужен рефетч списка бесед.
 */
export function classifyUnreadBucket(
  conversation: Pick<ConversationListItem, 'type' | 'muted' | 'mutedUntil' | 'following'>,
  message: Pick<
    ChatMessage,
    'urgent' | 'kind' | 'block' | 'mentionedUserIds' | 'replyToId' | 'reply'
  >,
  meId: string,
  now: number = Date.now(),
): 'urgent' | 'important' | 'normal' | 'quiet' | 'none' | null {
  // Приветствие нового сотрудника в «Общем чате» (`company_member_joined`) считается тихой точкой
  // (`unread_quiet` синхронно с `UNREAD_BUCKETS_LATERAL`); прочие системные логи — `none` (#733, #1590).
  const isQuietWelcome = message.kind === 'system' && isQuietUnreadSystemBlock(message.block);
  if (message.kind === 'system' && !isQuietWelcome) return 'none';
  if (isQuietWelcome) return conversation.following === false ? 'none' : 'quiet';
  if (message.urgent) return 'urgent';
  if (message.replyToId !== null && !message.reply?.author) return null;
  const mentions = message.mentionedUserIds ?? [];
  const effectivelyMuted = isConversationEffectivelyMuted(conversation, now);
  // `@упоминания`, `@all` и прямой `reply` в не-`direct` беседах пробивают `muted` (#2021).
  const isMentionOrReply =
    mentions.includes(meId) ||
    mentions.includes('all') ||
    (conversation.type !== 'direct' &&
      message.replyToId !== null &&
      message.reply?.author?.id === meId);
  if (isMentionOrReply) return 'important';
  if (!effectivelyMuted && conversation.type === 'direct') return 'important';
  if (conversation.following === false) return 'none';
  const isRegularKind =
    message.kind === undefined || message.kind === 'text' || message.kind === 'poll';
  if (!effectivelyMuted && isRegularKind) return 'normal';
  return 'quiet';
}

/** Синхронный патч lastMessage и счётчика непрочитанных в кэшах списка бесед (#1403, #1431, #1955):
 *  устраняет массовый рефетч GET /chat/conversations на каждое сообщение в общий чат.
 *  Для ответов в тредах каналов (`threadRootId !== null`) патчит только свой ответ либо
 *  подтверждённо наблюдаемый тред (`opts.watchedThread === true`).
 *  Возвращает true, если беседа найдена в кэше и классификация бакета однозначна. */
export function patchConversationLastMessage(
  queryClient: QueryClient,
  conversationId: string,
  message: ChatMessage,
  meId: string | null = null,
  opts: { watchedThread?: boolean } = {},
): boolean {
  if (isMessageDeleted(message.id)) return false;
  const isThreadReply = message.threadRootId !== null;
  const isOwnThreadReply = isThreadReply && meId !== null && message.author.id === meId;
  if (isThreadReply && !isOwnThreadReply && !opts.watchedThread) return false;
  if (isThreadReply && message.kind === 'system') return false;
  if (isThreadReply && message.threadRootId) {
    clearThreadUnwatched(conversationId, message.threadRootId);
  }
  let exactBucket = true;
  const increments: Array<{
    conversation: ConversationListItem;
    bucket: 'urgent' | 'important' | 'normal' | 'quiet';
  }> = [];
  const found = updateConversationCaches(queryClient, conversationId, (conversation) => {
    if (isThreadReply && conversation.type !== 'project_channel') return conversation;
    const last = conversation.lastMessage;
    if (last !== null && last.seq > message.seq) return conversation;
    if (last !== null && last.seq === message.seq) {
      // Не откатываем readAt, если локально уже известно о прочтении и не было
      // осознанной правки с колокольчиком (`editNotifiedAt`, #1624).
      const lastNotified = last.editNotifiedAt ?? null;
      const nextNotified = message.editNotifiedAt ?? null;
      const keepReadAt =
        last.readAt !== null && message.readAt === null && lastNotified === nextNotified;
      if (keepReadAt) {
        // При тихой правке обновляем текст/editedAt, сохраняя локальный readAt.
        if (last.editedAt === message.editedAt && last.text === message.text) return conversation;
        return { ...conversation, lastMessage: { ...message, readAt: last.readAt } };
      }
      if (
        last.readAt === message.readAt &&
        last.editedAt === message.editedAt &&
        lastNotified === nextNotified
      ) {
        return conversation;
      }
      return { ...conversation, lastMessage: message };
    }
    // Системные логи (`kind='system'`) не поднимают чат вверх списка — `lastActivityAt`
    // остаётся прежним синхронно с сервером (без `touchLastMessageAt`, #733).
    const lastActivityAt =
      message.kind === 'system'
        ? conversation.lastActivityAt
        : conversation.lastActivityAt === null || message.createdAt > conversation.lastActivityAt
          ? message.createdAt
          : conversation.lastActivityAt;
    const isForeignNew =
      meId !== null &&
      message.author.id !== meId &&
      (isThreadReply || message.seq > conversation.myLastReadSeq) &&
      (last === null || message.seq > last.seq);
    if (!isForeignNew) {
      return { ...conversation, lastMessage: message, lastActivityAt };
    }
    const bucket = classifyUnreadBucket(conversation, message, meId);
    if (bucket === null) {
      exactBucket = false;
      return { ...conversation, lastMessage: message, lastActivityAt };
    }
    if (bucket === 'none') {
      return { ...conversation, lastMessage: message, lastActivityAt };
    }
    const baseUnread = conversation.unread ?? { urgent: 0, important: 0, normal: 0, quiet: 0 };
    const nextUnread = { ...baseUnread, [bucket]: baseUnread[bucket] + 1 };
    // Локальный инкремент `unreadMentionsCount` при входящем `@упоминании`/`@all` или прямом `reply` вне `direct` (#1845).
    const mentions = message.mentionedUserIds ?? [];
    const isMentionOrDirectReply =
      message.kind !== 'system' &&
      (mentions.includes(meId) ||
        mentions.includes('all') ||
        (conversation.type !== 'direct' &&
          message.replyToId !== null &&
          message.reply?.author?.id === meId));
    const nextUnreadMentionsCount = isMentionOrDirectReply
      ? (conversation.unreadMentionsCount ?? 0) + 1
      : conversation.unreadMentionsCount;
    if (increments.length === 0) increments.push({ conversation, bucket });
    return {
      ...conversation,
      lastMessage: message,
      lastActivityAt,
      unreadCount: conversation.unreadCount + 1,
      unread: nextUnread,
      ...(nextUnreadMentionsCount !== undefined
        ? { unreadMentionsCount: nextUnreadMentionsCount }
        : {}),
    };
  });
  const increment = increments[0];
  if (found && increment) {
    addIncomingUnreadToSummaries(queryClient, increment.conversation, increment.bucket);
  }
  if (found) {
    const updated = cachedConversation(queryClient, conversationId);
    if (updated) syncUnreadOnlyConversationCaches(queryClient, updated);
    else invalidateActiveUnreadOnlyQueries(queryClient);
  } else {
    invalidateActiveUnreadOnlyQueries(queryClient);
  }
  return found && exactBucket;
}

/** Поиск UserRef читателя/реагировавшего в закэшированных списках бесед (#124, #1403, #1516). */
export function readerRefFromCache(
  queryClient: QueryClient,
  conversationId: string,
  userId: string,
): ConversationListItem['membersPreview'][number] | null {
  return (
    cachedConversation(queryClient, conversationId)?.membersPreview?.find((r) => r.id === userId) ??
    null
  );
}

export { applyReadToMessage, patchMessagesReadBy, pruneRemovedReader } from './ws-apply-read-by.js';
export {
  fetchSafeConversationPage,
  mergeStaleConversationItem,
  mergeStaleConversationPage,
  mergeStaleConversationRow,
} from './ws-apply-conversations-merge.js';
