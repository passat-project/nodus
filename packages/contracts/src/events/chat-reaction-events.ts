import { z } from 'zod';

import { conversationTypeSchema } from '../chat/chat.schemas.js';

/**
 * Схемы payload событий реакций и якорей непрочитанных упоминаний/реакций (#1845;
 * вынесено из `chat-events.ts`, I5).
 */
export const chatReactionPayloadSchema = z.object({
  conversationId: z.uuid(),
  messageId: z.uuid(),
  emoji: z.string().min(1),
  userId: z.uuid(),
  /** Автор исходного сообщения (#1845): для адресной доставки сердечка в `user:{id}`
   *  и генерации уведомления о реакции без кросс-модульного чтения БД (I3). */
  messageAuthorId: z.uuid().optional(),
  /** Порядковый номер сообщения в беседе (#1845). */
  messageSeq: z.number().int().positive().optional(),
  /** Корневой пост треда (null — сообщение в основной ленте, #1845). */
  threadRootId: z.uuid().nullable().optional(),
  /** Короткое превью исходного сообщения или подпись вложения для уведомления (#1845). */
  messagePreview: z.string().nullable().optional(),
  /** Заголовок беседы для уведомления о реакции (#1845). */
  conversationTitle: z.string().nullable().optional(),
  /** Тип беседы (`direct|group|project_channel|task|letter|...`, #1845). */
  conversationType: conversationTypeSchema.optional(),
  /** Актуальный счётчик непросмотренных реакций автора в этой беседе после события (#1845). */
  unreadReactionsCount: z.number().int().min(0).optional(),
});
export type ChatReactionPayload = z.infer<typeof chatReactionPayloadSchema>;

/** Прочтение непросмотренных реакций автора (#1845): личное событие для синхронизации устройств. */
export const chatReactionsReadPayloadSchema = z.object({
  conversationId: z.uuid(),
  userId: z.uuid(),
  /** Какие сообщения были просмотрены (пусто при `all: true`). */
  messageIds: z.array(z.uuid()).optional(),
  /** Сброшены все реакции беседы или треда `threadRootId`. */
  all: z.boolean().optional(),
  threadRootId: z.uuid().nullable().optional(),
  /** Актуальный остаток непросмотренных реакций в беседе. */
  unreadReactionsCount: z.number().int().min(0),
});
export type ChatReactionsReadPayload = z.infer<typeof chatReactionsReadPayloadSchema>;

/** Сброс непрочитанных упоминаний по ПКМ (#1845): личное событие для синхронизации устройств. */
export const chatMentionsReadPayloadSchema = z.object({
  conversationId: z.uuid(),
  userId: z.uuid(),
  threadRootId: z.uuid().nullable().optional(),
  /** Актуальный остаток непрочитанных упоминаний в беседе. */
  unreadMentionsCount: z.number().int().min(0),
});
export type ChatMentionsReadPayload = z.infer<typeof chatMentionsReadPayloadSchema>;
