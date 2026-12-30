import { z } from 'zod';

/**
 * Якоря непрочитанных упоминаний и непросмотренных реакций в беседе (#1845):
 * модель Bitrix24 `anchors` + Telegram `unreadMentions`/`unreadReactions` —
 * хронологическая очередь (от старых к новым) для плавающих кнопок `@` и `♥`.
 */

/** Якорь непрочитанного упоминания (`@я`, `@Все` или прямой `reply` вне `direct`). */
export const unreadMentionAnchorSchema = z.object({
  messageId: z.uuid(),
  seq: z.number().int().positive(),
  /** Корневой пост треда (null — сообщение в основной ленте беседы). */
  threadRootId: z.uuid().nullable(),
});
export type UnreadMentionAnchor = z.infer<typeof unreadMentionAnchorSchema>;

/** Якорь сообщения с непросмотренными реакциями на мои сообщения. */
export const unreadReactionAnchorSchema = z.object({
  messageId: z.uuid(),
  seq: z.number().int().positive(),
  /** Корневой пост треда (null — сообщение в основной ленте беседы). */
  threadRootId: z.uuid().nullable(),
  /** Число непросмотренных реакций на этом сообщении (разных людей/эмодзи). */
  count: z.number().int().positive(),
});
export type UnreadReactionAnchor = z.infer<typeof unreadReactionAnchorSchema>;

/** Ответ `GET /chat/conversations/:id/unread-anchors`. */
export const conversationUnreadAnchorsSchema = z.object({
  /** Непрочитанные упоминания в хронологическом порядке (старые первыми). */
  mentions: z.array(unreadMentionAnchorSchema),
  /** Сообщения с непросмотренными реакциями в хронологическом порядке (старые первыми). */
  reactions: z.array(unreadReactionAnchorSchema),
  /** Общее число непросмотренных реакций (сумма `reactions[].count`). */
  unreadReactionsCount: z.number().int().min(0),
  /** Общее число непрочитанных упоминаний (`mentions.length`). */
  unreadMentionsCount: z.number().int().min(0),
});
export type ConversationUnreadAnchors = z.infer<typeof conversationUnreadAnchorsSchema>;

/** Тело `POST /chat/conversations/:id/reactions/read` — прочтение реакций
 *  при появлении сообщения в вьюпорте, переходе по кнопке `♥` или ПКМ «Прочитать все». */
export const readReactionsBodySchema = z
  .object({
    /** Конкретные сообщения, чьи непросмотренные реакции увидены на экране. */
    messageIds: z.array(z.uuid()).min(1).max(100).optional(),
    /** Пометить просмотренными все реакции беседы (или одного треда `threadRootId`). */
    all: z.boolean().optional(),
    /** Ограничить сброс одним тредом при `all: true`. */
    threadRootId: z.uuid().nullable().optional(),
  })
  .refine((v) => v.all === true || (v.messageIds !== undefined && v.messageIds.length > 0), {
    message: 'messageIds or all=true required',
  });
export type ReadReactionsBody = z.infer<typeof readReactionsBodySchema>;

/** Ответ `POST /chat/conversations/:id/reactions/read`. */
export const readReactionsResultSchema = z.object({
  /** Сколько непросмотренных реакций погашено этим вызовом. */
  clearedCount: z.number().int().min(0),
  /** Точный остаток непросмотренных реакций в беседе после гашения. */
  unreadReactionsCount: z.number().int().min(0),
});
export type ReadReactionsResult = z.infer<typeof readReactionsResultSchema>;

/** Тело `POST /chat/conversations/:id/mentions/read` — ПКМ «Отметить все упоминания прочитанными»
 *  без сдвига курсора чтения обычных сообщений (`last_feed_read_seq`). */
export const readMentionsBodySchema = z.object({
  /** Если передан — сбросить упоминания только в этом треде (иначе во всей беседе). */
  threadRootId: z.uuid().nullable().optional(),
});
export type ReadMentionsBody = z.infer<typeof readMentionsBodySchema>;

/** Ответ `POST /chat/conversations/:id/mentions/read`. */
export const readMentionsResultSchema = z.object({
  /** Остаток непрочитанных упоминаний в беседе после сброса. */
  unreadMentionsCount: z.number().int().min(0),
});
export type ReadMentionsResult = z.infer<typeof readMentionsResultSchema>;
