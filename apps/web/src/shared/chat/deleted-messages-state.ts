import type { ChatMessage, Paginated } from '@nodus/contracts';
import type { QueryClient } from '@tanstack/react-query';

import { registerSessionReset } from '../session-reset.js';
import { chatKeys } from './chat-keys.js';
import { notifyGalleryMessageDeleted } from './media-lightbox-store.js';
import { predictTombstone } from './message-cache.js';
import { prunePinsInCache } from './pin-cache.js';
import { useVoicePlayerStore } from './voice/voice-player-store.js';
import { updateConversationCaches } from './ws-apply-conversations.js';

/**
 * Координация оптимистичных и WS-удалений сообщений (#1525):
 *
 * 1. `pendingDeletes` — ref-count id сообщений, чья мутация удаления (одиночного
 *    или `batch-delete` из 20–30 сообщений) сейчас летит на сервер. Серверный
 *    `batchDelete` коммитит сообщения по одному и шлёт `chat.message_deleted` на
 *    каждое; без этого реестра промежуточный WS-рефеч `GET /messages` посреди
 *    пакета возвращал ещё не удалённый хвост, из-за чего вся лента прыгала вверх
 *    и обратно вниз.
 * 2. `recentlyDeleted` — id недавно удалённых сообщений с TTL 30 с. Нужен
 *    `mergeStaleConversationPage`, чтобы защита от гонки рефетча (#1403) не
 *    перезатирала серверный откат `lastMessage` (предыдущее сообщение или `null`)
 *    только что удалённым сообщением с более высоким `seq`.
 */

const DELETED_TTL_MS = 30_000;

/** Активные в полёте удаления: messageId → число активных мутаций. */
const pendingDeletes = new Map<string, number>();

/** Недавно удалённые сообщения: messageId → метка истечения TTL (performance.now). */
const recentlyDeleted = new Map<string, number>();

/** Недавно отписанные треды (`conversationId:rootId` → TTL, #1955): защищает от
 *  заморозки устаревшего ответа в `mergeStaleConversationRow` после снятия «Следить». */
const recentlyUnwatchedThreads = new Map<string, number>();

const UNWATCHED_TTL_MS = 15_000;

/** Очищает истёкшие записи `recentlyDeleted`, чтобы карта не росла без границ. */
function pruneDeleted(now: number): void {
  for (const [id, expiresAt] of recentlyDeleted) {
    if (expiresAt <= now) recentlyDeleted.delete(id);
  }
}

/** Помечает тред как только что отписанный, чтобы свежий ответ сервера откатил `lastMessage`. */
export function markThreadUnwatched(conversationId: string, threadRootId: string): void {
  const now = performance.now();
  for (const [key, expiresAt] of recentlyUnwatchedThreads) {
    if (expiresAt <= now) recentlyUnwatchedThreads.delete(key);
  }
  recentlyUnwatchedThreads.set(`${conversationId}:${threadRootId}`, now + UNWATCHED_TTL_MS);
}

/** Снимает пометку отписки (при новом ответе или повторной подписке на тред). */
export function clearThreadUnwatched(conversationId: string, threadRootId: string): void {
  recentlyUnwatchedThreads.delete(`${conversationId}:${threadRootId}`);
}

/** Проверяет, был ли тред недавно отписан текущим пользователем (#1955). */
export function isThreadRecentlyUnwatched(conversationId: string, threadRootId: string): boolean {
  const key = `${conversationId}:${threadRootId}`;
  const expiresAt = recentlyUnwatchedThreads.get(key);
  if (expiresAt === undefined) return false;
  if (expiresAt <= performance.now()) {
    recentlyUnwatchedThreads.delete(key);
    return false;
  }
  return true;
}

/** Регистрирует id сообщений, удаление которых стартовало и ещё идёт на сервере. */
export function addPendingDeletes(ids: readonly string[]): void {
  for (const id of ids) {
    pendingDeletes.set(id, (pendingDeletes.get(id) ?? 0) + 1);
  }
}

/** Снимает регистрацию активного удаления (вызывается в `onSettled` / `onError`). */
export function removePendingDeletes(ids: readonly string[]): void {
  for (const id of ids) {
    const count = pendingDeletes.get(id) ?? 0;
    if (count <= 1) pendingDeletes.delete(id);
    else pendingDeletes.set(id, count - 1);
  }
}

/** Находится ли сообщение прямо сейчас в полёте локальной мутации удаления. */
export function isPendingDelete(id: string): boolean {
  return (pendingDeletes.get(id) ?? 0) > 0;
}

/** Помечает сообщения как удалённые (для защиты от воскрешения в `lastMessage`). */
export function markMessagesDeleted(ids: readonly string[]): void {
  const now = performance.now();
  pruneDeleted(now);
  const expiresAt = now + DELETED_TTL_MS;
  for (const id of ids) recentlyDeleted.set(id, expiresAt);
}

/** Снимает пометку удаления при откате неудавшейся мутации. */
export function unmarkMessagesDeleted(ids: readonly string[]): void {
  for (const id of ids) recentlyDeleted.delete(id);
}

/** Было ли сообщение недавно удалено (оптимистично или по WS). */
export function isMessageDeleted(id: string): boolean {
  const expiresAt = recentlyDeleted.get(id);
  if (expiresAt === undefined) return false;
  if (expiresAt <= performance.now()) {
    recentlyDeleted.delete(id);
    return false;
  }
  return true;
}

/** Исключает из страницы ленты сообщения, чьё удаление прямо сейчас летит на сервер. */
export function filterPendingDeletedPage(page: Paginated<ChatMessage>): Paginated<ChatMessage> {
  if (pendingDeletes.size === 0) return page;
  const items = page.items.filter((m) => !isPendingDelete(m.id));
  return items.length === page.items.length ? page : { ...page, items };
}

/** Находит в кэше ленты последнее живое корневое сообщение (для превью списка бесед после удаления). */
export function findLastLiveRootMessage(
  queryClient: QueryClient,
  conversationId: string,
  excludedIds: ReadonlySet<string>,
): ChatMessage | null {
  const data = queryClient.getQueryData<Paginated<ChatMessage>>(chatKeys.messages(conversationId));
  if (!data) return null;
  for (let i = data.items.length - 1; i >= 0; i -= 1) {
    const item = data.items[i]!;
    if (item.threadRootId === null && !item.deletedAt && !excludedIds.has(item.id)) {
      return item;
    }
  }
  return null;
}

/**
 * Оптимистично обновляет `lastMessage` беседы во всех кэшах списка при удалении
 * одного или пачки сообщений (#1525): если удалённое сообщение было последним,
 * превью мгновенно переключается на предыдущее живое сообщение (или `null`).
 * Возвращает функцию отката к прежнему `lastMessage`/`lastActivityAt` для `onError` (I4).
 */
export function patchConversationLastMessageOnDelete(
  queryClient: QueryClient,
  conversationId: string,
  deletedIds: ReadonlySet<string>,
): () => void {
  if (deletedIds.size === 0) return () => undefined;
  const replacement = findLastLiveRootMessage(queryClient, conversationId, deletedIds);
  let previous: {
    lastMessage: ChatMessage | null;
    lastActivityAt: string | null;
  } | null = null;
  updateConversationCaches(queryClient, conversationId, (conversation) => {
    const last = conversation.lastMessage;
    if (!last || !deletedIds.has(last.id)) return conversation;
    if (previous === null) {
      previous = { lastMessage: last, lastActivityAt: conversation.lastActivityAt };
    }
    return {
      ...conversation,
      lastMessage: replacement,
      lastActivityAt: replacement ? replacement.createdAt : conversation.lastActivityAt,
    };
  });
  return () => {
    if (!previous) return;
    const saved = previous;
    updateConversationCaches(queryClient, conversationId, (conversation) => ({
      ...conversation,
      lastMessage: saved.lastMessage,
      lastActivityAt: saved.lastActivityAt,
    }));
  };
}

/**
 * Выполняет локальные сайд-эффекты WS-удаления (плеер, лайтбокс, пометка `recentlyDeleted`)
 * и возвращает `true`, если это эхо активной локальной мутации и промежуточный рефеч ленты не нужен (#1525).
 */
export function handleWsMessageDeleted(messageId: unknown): boolean {
  if (typeof messageId !== 'string') return false;
  useVoicePlayerStore.getState().stopIfMessage(messageId);
  notifyGalleryMessageDeleted(messageId);
  markMessagesDeleted([messageId]);
  return isPendingDelete(messageId);
}

/**
 * Локально применяет WS-событие `chat.message_deleted` ко всем кэшам ленты, тредов
 * и списка бесед (#1956): сообщение мгновенно исчезает (`obliterated: true`) или
 * превращается в надгробие (`obliterated: false`) без ожидания `GET /messages`,
 * включая догруженную историю глубже последних 100 сообщений и моменты сетевых сбоев.
 */
export function applyWsMessageDeleted(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  obliterated: boolean,
): void {
  // До прохода по кэшам определяем корень треда, если удаляется живой ответ
  // (порядок обхода ленты и открытых тредов в QueryCache не гарантирован).
  let decrementedRootId: string | null = null;
  for (const [, data] of queryClient.getQueriesData<Paginated<ChatMessage>>({
    queryKey: chatKeys.messages(conversationId),
  })) {
    const target = data?.items.find((m) => m.id === messageId);
    if (target?.threadRootId && target.deletedAt === null) {
      decrementedRootId = target.threadRootId;
      break;
    }
  }
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(conversationId) },
    (old) => {
      if (!old) return old;
      let touched = false;
      const nextItems: ChatMessage[] = [];
      for (const m of old.items) {
        if (m.id === messageId) {
          if (obliterated) {
            touched = true;
            continue;
          }
          if (m.deletedAt === null) {
            touched = true;
            nextItems.push(predictTombstone(m));
            continue;
          }
          nextItems.push(m);
          continue;
        }
        if (
          m.reply?.id === messageId &&
          (!m.reply.deleted || m.reply.obliterated !== obliterated)
        ) {
          touched = true;
          nextItems.push({
            ...m,
            reply: {
              ...m.reply,
              text: '',
              quoteText: null,
              attachmentKind: null,
              voiceDurationMs: null,
              stickerUrl: null,
              stickerEmoji: null,
              stickerMime: null,
              deleted: true,
              obliterated,
            },
          });
          continue;
        }
        nextItems.push(m);
      }
      if (decrementedRootId) {
        for (let i = 0; i < nextItems.length; i += 1) {
          const item = nextItems[i]!;
          if (item.id === decrementedRootId && item.threadRepliesCount > 0) {
            touched = true;
            nextItems[i] = { ...item, threadRepliesCount: item.threadRepliesCount - 1 };
          }
        }
      }
      return touched ? { ...old, items: nextItems } : old;
    },
  );

  if (obliterated) {
    // Обновляем превью на предыдущее сообщение только если лента есть в кэше;
    // для неоткрытой беседы не затираем lastMessage в null — его принесёт рефетч списка.
    if (queryClient.getQueryData(chatKeys.messages(conversationId)) !== undefined) {
      patchConversationLastMessageOnDelete(queryClient, conversationId, new Set([messageId]));
    }
  } else {
    updateConversationCaches(queryClient, conversationId, (conversation) => {
      const last = conversation.lastMessage;
      if (!last || last.id !== messageId || last.deletedAt !== null) return conversation;
      return { ...conversation, lastMessage: predictTombstone(last) };
    });
  }

  // Удалённое сообщение автоматически снимается с закрепов на сервере (#2060):
  // мгновенно убираем его из кэша панели закрепов, не дожидаясь refetch.
  if (typeof queryClient.getQueryData === 'function') {
    prunePinsInCache(queryClient, conversationId, new Set([messageId]));
  }
}

/**
 * Если устаревший серверный ответ принёс живое свежеудалённое `lastMessage`, пока кэш
 * уже откатился на предыдущее (или `null`) либо превратил его в надгробие, возвращает
 * исправленную строку беседы (#1525, #1956).
 */
export function keepRolledBackLastMessage<
  T extends {
    lastMessage: { id: string; deletedAt: string | null } | null;
    lastActivityAt: string | null;
  },
>(cached: T | undefined, row: T): T | null {
  const incoming = row.lastMessage;
  if (!cached || !incoming || incoming.deletedAt !== null || !isMessageDeleted(incoming.id)) {
    return null;
  }
  if (
    cached.lastMessage &&
    cached.lastMessage.deletedAt === null &&
    isMessageDeleted(cached.lastMessage.id)
  ) {
    return null;
  }
  return { ...row, lastMessage: cached.lastMessage, lastActivityAt: cached.lastActivityAt };
}

/** Сбрасывает состояние реестров (при смене сессии и для изоляции unit-тестов). */
export function resetDeletedMessagesState(): void {
  pendingDeletes.clear();
  recentlyDeleted.clear();
  recentlyUnwatchedThreads.clear();
}

registerSessionReset(resetDeletedMessagesState);
