import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import { messageTextFormatSchema } from '../rich-text/rich-text.schemas.js';

/** Пакетное удаление (лимит 100 — явный, как у Telegram; превышение —
 *  ошибка валидации, не молчаливое обрезание). */
export const batchDeleteMessagesBodySchema = z.object({
  messageIds: z.array(z.uuid()).min(1).max(100),
});
export type BatchDeleteMessagesBody = z.infer<typeof batchDeleteMessagesBodySchema>;

/** Состояние трэда для ТЕКУЩЕГО пользователя (раунд 3, «честная видимость
 *  уведомлений»: счётчик трэда и точку «есть новые» видит только наблюдатель).
 *  Наблюдатель = нажал «Следить», писал в трэде, отмечен @ или автор поста. */
export const threadStateSchema = z.object({
  threadRootId: z.uuid(),
  /** Я наблюдатель этого трэда (кнопка «Следить» в шапке окна треда). */
  watched: z.boolean(),
  /** Непрочитанные чужие ответы с моего watermark трэда (0 у не-наблюдателей). */
  unreadCount: z.number().int().min(0),
  /** Число непросмотренных реакций на мои сообщения внутри этого треда (#1845). */
  unreadReactionsCount: z.number().int().min(0).optional(),
  /** Число непрочитанных упоминаний внутри этого треда (#1845). */
  unreadMentionsCount: z.number().int().min(0).optional(),
});
export type ThreadState = z.infer<typeof threadStateSchema>;

/** GET /chat/conversations/:id/threads/state — снимок состояний всех трэдов
 *  беседы, где текущий пользователь — наблюдатель (не пагинируется: объём
 *  ограничен числом трэдов беседы у одного пользователя). */
export const threadStateListSchema = z.object({ items: z.array(threadStateSchema) });
export type ThreadStateList = z.infer<typeof threadStateListSchema>;

/** Фильтр панели «Обсуждения» канала (#1955): только наблюдаемые пользователем или все треды. */
export const channelThreadsScopeSchema = z.enum(['mine', 'all']);
export type ChannelThreadsScope = z.infer<typeof channelThreadsScopeSchema>;

/** Запрос списка обсуждений канала (`GET /chat/conversations/:id/threads`, #1955). */
export const listChannelThreadsQuerySchema = cursorQuerySchema.extend({
  scope: channelThreadsScopeSchema.default('mine'),
});
export type ListChannelThreadsQuery = z.infer<typeof listChannelThreadsQuerySchema>;

/** Вид первого вложения сообщения для компактного превью строки треда (#1955). */
export const channelThreadAttachmentKindSchema = z.enum([
  'image',
  'video',
  'voice',
  'file',
  'sticker',
]);
export type ChannelThreadAttachmentKind = z.infer<typeof channelThreadAttachmentKindSchema>;

/** Снимок последнего живого ответа в треде канала для панели «Обсуждения» (#1955). */
export const channelThreadLastReplySchema = z.object({
  id: z.uuid(),
  seq: z.number().int().positive(),
  author: userRefSchema,
  text: z.string(),
  textFormat: messageTextFormatSchema.optional(),
  attachmentKind: channelThreadAttachmentKindSchema.nullable(),
  createdAt: z.iso.datetime(),
});
export type ChannelThreadLastReply = z.infer<typeof channelThreadLastReplySchema>;

/** Элемент списка обсуждений канала, отсортированного по последнему ответу сверху (#1955). */
export const channelThreadItemSchema = z.object({
  threadRootId: z.uuid(),
  rootSeq: z.number().int().positive(),
  rootAuthor: userRefSchema,
  rootText: z.string(),
  rootTextFormat: messageTextFormatSchema.optional(),
  rootDeleted: z.boolean(),
  rootAttachmentKind: channelThreadAttachmentKindSchema.nullable(),
  rootCreatedAt: z.iso.datetime(),
  repliesCount: z.number().int().positive(),
  unreadCount: z.number().int().min(0),
  watching: z.boolean(),
  lastReply: channelThreadLastReplySchema,
  lastActivityAt: z.iso.datetime(),
});
export type ChannelThreadItem = z.infer<typeof channelThreadItemSchema>;

/** POST /chat/conversations/:id/threads/:rootId/watch — toggle наблюдения
 *  (идемпотентный: повтор с тем же Idempotency-Key возвращает первый результат).
 *  Watching=false снимает наблюдение кнопкой (реплай/@ добавят снова). */
export const threadWatchResultSchema = z.object({ watching: z.boolean() });
export type ThreadWatchResult = z.infer<typeof threadWatchResultSchema>;

/** POST /chat/conversations/:id/messages/:messageId/listened — отметка о
 *  прослушивании голосового сообщения текущим пользователем (#1172):
 *  идемпотентна, гасит точку «не прослушано» в ленте и других вкладках. */
export const voiceListenedResultSchema = z.object({
  messageId: z.uuid(),
  listened: z.boolean(),
});
export type VoiceListenedResult = z.infer<typeof voiceListenedResultSchema>;
