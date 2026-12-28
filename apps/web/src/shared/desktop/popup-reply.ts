import type { QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  MessageLookupResult,
  PopupReplyEvent,
  ReadConversationResult,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { invalidateNow } from '../api/task-invalidate.js';
import { useAuthStore } from '../auth-store.js';
import { chatKeys } from '../chat/chat-keys.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { applyReadReceipt } from '../chat/read-receipt-cache.js';
import { enqueueSend } from '../chat/send-queue.js';
import { isEntityId } from '../lib/entity-id.js';
import { currentSessionEpoch } from '../lib/session-epoch.js';
import { syncOwnRead } from '../socket/read-sync.js';
import { takePopupTarget, type PopupTarget } from './popup-targets.js';

/** Префикс id попапа правки (journal-popup): дедуп стека отдельно от оригинала. */
const EDIT_PREFIX = 'edit:';

/** Проверяет, что за время асинхронных шагов сессия и пользователь не сменились (W15-10). */
function isSameSession(epoch: number, userId: string): boolean {
  return currentSessionEpoch() === epoch && useAuthStore.getState().user?.id === userId;
}

/** Проверяет, что ошибка отправки вызвана недоступностью цели цитаты (удалённое или системное сообщение). */
function isReplyTargetRejected(error: unknown): boolean {
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
  return status === 404 || status === 403;
}

/**
 * Определяет `replyToId` для быстрого ответа из пуш-уведомления (#1844):
 * цепляем цитату на конкретное сообщение-причину во всех чатах и тредах, кроме
 * ответа на корневой пост канала проекта (там сам ответ открывает тред поста,
 * как в интерфейсе портала).
 */
export function replyTargetMessageId(queryClient: QueryClient, target: PopupTarget): string | null {
  if (!target.messageId || !isEntityId(target.messageId)) return null;
  const type =
    target.conversationType ?? cachedConversation(queryClient, target.conversationId)?.type;
  if (type === 'project_channel' && !target.threadRootId) return null;
  return target.messageId;
}

/**
 * Быстрый ответ из попапа оболочки (#1077, W15-10, #1844): ответ уходит туда же, куда
 * ответ из интерфейса — в тред сообщения, на пост канала — в его обсуждение
 * (в канале «Ответить» всегда ведёт в тред), в личной и групповой беседе —
 * в ленту с цитатой `replyToId` на исходное сообщение. Отправка — через очередь
 * беседы (сериализация #243, идемпотентность #48); если оригинал успели удалить
 * до отправки (404/403), повторяем отправку без `replyToId`; при смене сессии
 * ответ и квитанция отменяются.
 */
export async function sendPopupReply(
  queryClient: QueryClient,
  event: PopupReplyEvent,
  onFailure: (conversationId: string, threadRootId: string | null) => void,
): Promise<void> {
  const userId = useAuthStore.getState().user?.id ?? null;
  if (!userId) return;
  const epoch = currentSessionEpoch();
  const target = await resolvePopupTarget(event);
  if (!isSameSession(epoch, userId)) return;
  const threadRootId = replyThreadRootId(queryClient, target);
  const replyToId = replyTargetMessageId(queryClient, target);
  const postMessage = (withReplyToId: string | null): Promise<ChatMessage> =>
    api<ChatMessage>(`/chat/conversations/${event.conversationId}/messages`, {
      method: 'POST',
      idempotencyKey: crypto.randomUUID(),
      // Optional-поля не шлём вовсе: серверная zod-схема ждёт отсутствующий
      // ключ (undefined), а не null (400, как у хука отправки).
      body: {
        text: event.text,
        urgent: false,
        ...(threadRootId ? { threadRootId } : {}),
        ...(withReplyToId ? { replyToId: withReplyToId } : {}),
      },
    });
  let sent: ChatMessage;
  try {
    sent = await enqueueSend(event.conversationId, async () => {
      if (!isSameSession(epoch, userId)) {
        return Promise.reject(new Error('session_changed'));
      }
      try {
        return await postMessage(replyToId);
      } catch (err: unknown) {
        // Оригинал могли бесследно удалить пока висел попап — шлём без цитаты, чтобы ответ не пропал.
        if (replyToId && isReplyTargetRejected(err) && isSameSession(epoch, userId)) {
          return postMessage(null);
        }
        throw err;
      }
    });
  } catch {
    if (isSameSession(epoch, userId)) onFailure(event.conversationId, threadRootId);
    return;
  }
  if (!isSameSession(epoch, userId)) return;
  markRepliedRead(queryClient, target, threadRootId, sent.seq, epoch, userId);
}

/**
 * Ответ из попапа = прочитано (#1078, #1677):
 * - ответ на **сообщение внутри треда** (`target.threadRootId !== null`) квитирует
 *   именно этот тред и не трогает общий `ownReadWatermark` канала (чтобы не гасить
 *   непрочитанный пост ленты или другой тред);
 * - ответ на **корневой пост канала** (`target.threadRootId === null`, а отправка
 *   ушла в `effectiveThreadRootId = messageId`) квитирует сам корневой пост в ленте
 *   канала (сам ответ уже поднял `thread_participants.last_read_seq` на сервере) и
 *   обновляет `threadStates`.
 */
function markRepliedRead(
  queryClient: QueryClient,
  target: PopupTarget,
  effectiveThreadRootId: string | null,
  replySeq: number,
  epoch: number,
  userId: string,
): void {
  const upToSeq = target.seq ?? replySeq;
  const { conversationId } = target;
  // Квитанция идёт в область самого сообщения-причины (лента для корневого поста, тред для ответа в треде).
  const readThreadRootId = target.threadRootId;
  const convType = target.conversationType ?? cachedConversation(queryClient, conversationId)?.type;
  const isChannelThreadRead =
    Boolean(readThreadRootId) && (!convType || convType === 'project_channel');
  void api<ReadConversationResult>(`/chat/conversations/${conversationId}/read`, {
    method: 'POST',
    body: { upToSeq, ...(readThreadRootId ? { threadRootId: readThreadRootId } : {}) },
  })
    // Число непрочитанного — из ответа сервера (#1127), не слепой ноль.
    .then((receipt) => {
      if (!isSameSession(epoch, userId)) return;
      // Не двигаем общий watermark всей беседы по квитанции треда канала (#1677).
      if (!isChannelThreadRead) {
        const readAtMs = receipt.readAt ? Date.parse(receipt.readAt) : undefined;
        syncOwnRead(
          conversationId,
          receipt.upToSeq,
          readAtMs !== undefined && !Number.isNaN(readAtMs) ? readAtMs : undefined,
        );
      }
      return applyReadReceipt(queryClient, conversationId, receipt, {
        threadRootId: readThreadRootId,
      });
    })
    .then(() => {
      if (!isSameSession(epoch, userId)) return;
      if (effectiveThreadRootId || readThreadRootId) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
        void invalidateNow(queryClient, chatKeys.channelThreads(conversationId));
      }
    })
    .catch(() => undefined);
}

/**
 * Цель попапа: запись реестра показа; промах (страница перезагружалась
 * между показом и ответом) — само сообщение через lookup беседы (только
 * участнику). id попапа идёт в адрес запроса только строгим UUID (#908).
 */
export async function resolvePopupTarget(event: PopupReplyEvent): Promise<PopupTarget> {
  const remembered = takePopupTarget(event.id);
  if (remembered && remembered.conversationId === event.conversationId) return remembered;
  const messageId = event.id.startsWith(EDIT_PREFIX)
    ? event.id.slice(EDIT_PREFIX.length)
    : event.id;
  const unknown: PopupTarget = {
    conversationId: event.conversationId,
    threadRootId: null,
    messageId: null,
    seq: null,
  };
  if (!isEntityId(messageId)) return unknown;
  try {
    const { items } = await api<MessageLookupResult>(
      `/chat/conversations/${event.conversationId}/messages/lookup?ids=${messageId}`,
    );
    const message = items.find((item) => item.id === messageId);
    return message
      ? { ...unknown, threadRootId: message.threadRootId, messageId, seq: message.seq }
      : { ...unknown, messageId };
  } catch {
    return { ...unknown, messageId };
  }
}

/** Куда уходит ответ: тред сообщения; корневой пост канала — его обсуждение;
 *  иначе (личная, группа, чат задачи/письма, тип неизвестен) — лента. */
export function replyThreadRootId(queryClient: QueryClient, target: PopupTarget): string | null {
  if (target.threadRootId) return target.threadRootId;
  const type =
    target.conversationType ?? cachedConversation(queryClient, target.conversationId)?.type;
  return type === 'project_channel' && target.messageId ? target.messageId : null;
}
