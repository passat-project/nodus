import type { MessagePin, Paginated } from '@nodus/contracts';
import type { QueryClient } from '@tanstack/react-query';

import { chatKeys } from './chat-keys.js';

/**
 * Локально удаляет указанные `messageIds` из кэша закрепов беседы (`chatKeys.pins`),
 * если кэш уже загружен (#2060). Возвращает предыдущий снапшот (для отката I4)
 * и флаг `removed`, показывающий, было ли затронуто хотя бы одно закреплённое сообщение.
 */
export function prunePinsInCache(
  queryClient: QueryClient,
  conversationId: string,
  messageIds: ReadonlySet<string>,
): { previous: Paginated<MessagePin> | undefined; removed: boolean } {
  const key = chatKeys.pins(conversationId);
  const previous = queryClient.getQueryData<Paginated<MessagePin>>(key);
  if (!previous || messageIds.size === 0) {
    return { previous, removed: false };
  }
  const nextItems = previous.items.filter((pin) => !messageIds.has(pin.message.id));
  if (nextItems.length === previous.items.length) {
    return { previous, removed: false };
  }
  queryClient.setQueryData<Paginated<MessagePin>>(key, {
    ...previous,
    items: nextItems,
  });
  return { previous, removed: true };
}

/**
 * Определяет, нужно ли инвалидировать кэш закрепов (`chatKeys.pins`) при WS-событии
 * `chat.message_deleted` или `chat.message_edited` (#2060):
 * - сервер явно пометил `wasPinned: true` при удалении закреплённого сообщения;
 * - либо `messageId` присутствует среди загруженных закрепов в кэше;
 * - либо запрос `pins` прямо сейчас летит в сети (`fetchStatus === 'fetching'`) и
 *   может принести устаревший снимок до удаления/правки.
 * Для обычных незакреплённых сообщений возвращает `false` (без шторма `GET /pins`).
 */
export function shouldInvalidatePinsOnMessageEvent(
  queryClient: QueryClient,
  conversationId: string,
  payload: Record<string, unknown>,
): boolean {
  if (payload.wasPinned === true) return true;
  const key = chatKeys.pins(conversationId);
  const state =
    typeof queryClient.getQueryState === 'function'
      ? queryClient.getQueryState<Paginated<MessagePin>>(key)
      : undefined;
  if (state?.fetchStatus === 'fetching') return true;
  const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
  if (!messageId) return false;
  const cached =
    typeof queryClient.getQueryData === 'function'
      ? queryClient.getQueryData<Paginated<MessagePin>>(key)
      : undefined;
  return Boolean(cached?.items.some((pin) => pin.message.id === messageId));
}
