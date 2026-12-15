/** Минимальный набор полей сообщения, достаточный для вычисления стабильного ключа. */
export interface StableMessageKeyInput {
  id: string;
  clientMessageId: string;
  author: { id: string };
}

/**
 * Стабильный ключ рендера сообщения (React `key`, ключ блока и серии окна ленты, #1525).
 *
 * При оптимистичной отправке (I4) сообщение создаётся с временным `id` (`tempId`),
 * а при подтверждении от сервера / WS-эхо получает постоянный серверный UUID.
 * В PostgreSQL действует `@@unique([authorId, clientMessageId])`, поэтому пара
 * `(author.id, clientMessageId)` уникальна в пределах ленты и НЕ меняется при
 * замене оптимистичного темпа серверной записью — DOM-узел, серия и измеренная
 * высота блока в `useFeedWindow` сохраняются без перемонтирования и мигания.
 *
 * Важно: `data-message-id` и `FeedBlock.messageIds` по-прежнему хранят актуальный
 * `message.id` для навигации (прыжки, квитанции просмотров, место чтения).
 */
export function stableMessageKey(message: StableMessageKeyInput): string {
  return message.clientMessageId ? `${message.author.id}:${message.clientMessageId}` : message.id;
}
