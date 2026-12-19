import type { QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  MessageLookupResult,
  PopupReplyEvent,
  ReadConversationResult,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { chatKeys } from '../chat/chat-keys.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { applyReadReceipt } from '../chat/read-receipt-cache.js';
import { enqueueSend } from '../chat/send-queue.js';
import { isEntityId } from '../lib/entity-id.js';
import { syncOwnRead } from '../socket/read-sync.js';
import { takePopupTarget, type PopupTarget } from './popup-targets.js';

/** Префикс id попапа правки (journal-popup): дедуп стека отдельно от оригинала. */
const EDIT_PREFIX = 'edit:';

/**
 * Быстрый ответ из попапа оболочки (#1077): ответ уходит туда же, куда
 * ответ из интерфейса — в тред сообщения, на пост канала — в его обсуждение
 * (в канале «Ответить» всегда ведёт в тред), в личной и групповой беседе —
 * в ленту. Отправка — через очередь беседы (сериализация #243,
 * идемпотентность #48); сбой — `onFailure` открывает место ответа, чтобы
 * пользователь повторил в композере. Отправленный ответ гасит
 * непрочитанность отвеченного сообщения (#1078).
 */
export async function sendPopupReply(
  queryClient: QueryClient,
  event: PopupReplyEvent,
  onFailure: (conversationId: string, threadRootId: string | null) => void,
): Promise<void> {
  const target = await resolvePopupTarget(event);
  const threadRootId = replyThreadRootId(queryClient, target);
  let sent: ChatMessage;
  try {
    sent = await enqueueSend(event.conversationId, () =>
      api<ChatMessage>(`/chat/conversations/${event.conversationId}/messages`, {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
        // Optional-поля не шлём вовсе: серверная zod-схема ждёт отсутствующий
        // ключ (undefined), а не null (400, как у хука отправки).
        body: { text: event.text, urgent: false, ...(threadRootId ? { threadRootId } : {}) },
      }),
    );
  } catch {
    onFailure(event.conversationId, threadRootId);
    return;
  }
  markRepliedRead(queryClient, target, threadRootId, sent.seq);
}

/**
 * Ответ из попапа = прочитано (#1078, #1677): квитанция до сообщения, на которое
 * ответили (seq из реестра; неизвестен — seq самого ответа), в ОБЛАСТИ отправки
 * (`threadRootId` — уже с учётом поста канала, где ответ всегда уходит в тред).
 * Пришедшее позже отвеченного остаётся непрочитанным. Сразу синхронизирует
 * собственный watermark/тосты/попапы через `syncOwnRead` и передаёт `threadRootId`
 * в `applyReadReceipt`, чтобы `readBy` и сводка обновлялись в нужной области.
 */
function markRepliedRead(
  queryClient: QueryClient,
  target: PopupTarget,
  effectiveThreadRootId: string | null,
  replySeq: number,
): void {
  const upToSeq = target.seq ?? replySeq;
  const { conversationId } = target;
  void api<ReadConversationResult>(`/chat/conversations/${conversationId}/read`, {
    method: 'POST',
    body: { upToSeq, ...(effectiveThreadRootId ? { threadRootId: effectiveThreadRootId } : {}) },
  })
    // Число непрочитанного — из ответа сервера (#1127), не слепой ноль.
    .then((receipt) => {
      const readAtMs = receipt.readAt ? Date.parse(receipt.readAt) : undefined;
      syncOwnRead(
        conversationId,
        receipt.upToSeq,
        readAtMs !== undefined && !Number.isNaN(readAtMs) ? readAtMs : undefined,
      );
      return applyReadReceipt(queryClient, conversationId, receipt, {
        threadRootId: effectiveThreadRootId,
      });
    })
    .then(() => {
      if (effectiveThreadRootId) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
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
