import type { ChatMessage, Paginated } from '@nodus/contracts';
import type { QueryClient } from '@tanstack/react-query';

import { registerSessionReset } from '../session-reset.js';
import { chatKeys } from './chat-keys.js';
import { notifyGalleryMessageDeleted } from './media-lightbox-store.js';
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

/** Очищает истёкшие записи `recentlyDeleted`, чтобы карта не росла без границ. */
function pruneDeleted(now: number): void {
  for (const [id, expiresAt] of recentlyDeleted) {
    if (expiresAt <= now) recentlyDeleted.delete(id);
  }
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
 * Если устаревший серверный ответ принёс свежеудалённое `lastMessage`, пока кэш
 * уже откатился на предыдущее (или `null`), возвращает исправленную строку беседы (#1525).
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
  if (cached.lastMessage && isMessageDeleted(cached.lastMessage.id)) return null;
  return { ...row, lastMessage: cached.lastMessage, lastActivityAt: cached.lastActivityAt };
}

/** Сбрасывает состояние реестров (при смене сессии и для изоляции unit-тестов). */
export function resetDeletedMessagesState(): void {
  pendingDeletes.clear();
  recentlyDeleted.clear();
}

registerSessionReset(resetDeletedMessagesState);
