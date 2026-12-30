import { z } from 'zod';

import { messageTextFormatSchema } from '../rich-text/rich-text.schemas.js';

/** Максимальная длина текста сообщения и черновика чата (уровень Mattermost: вмещает таблицы на 30–50 строк). */
export const MESSAGE_TEXT_MAX_LENGTH = 16000;

/** Режим тишины беседы: полное выключение (`all`) или тихие попапы без звука (`sound_only`, #2021). */
export const conversationMuteModeSchema = z.enum(['all', 'sound_only']);
export type ConversationMuteMode = z.infer<typeof conversationMuteModeSchema>;

/** Правка состояния беседы из контекстного меню (ПКМ, реф Telegram/Битрикс24):
 *  закрепить/уведомления (навсегда, на время или только без звука)/«посмотреть позже»/скрыть из списка. */
export const conversationUpdateBodySchema = z
  .object({
    pinned: z.boolean().optional(),
    muted: z.boolean().optional(),
    /** Временное выключение уведомлений до указанного момента UTC ISO (`null` — сбросить таймер, #2021). */
    mutedUntil: z.iso.datetime().nullable().optional(),
    /** Режим тишины (`sound_only` — попапы приходят молча; `all` — обычный режим, #2021). */
    muteMode: conversationMuteModeSchema.optional(),
    /** Отметка «Посмотреть позже»: `true` запрещена при непрочитанных (#1960). */
    snoozed: z.boolean().optional(),
    /** Скрыть из списка (архив беседы: история сохраняется, I15). Активность
     *  (отправка/пересылка) и открытие из поиска людей раскрывают беседу
     *  (модель Битрикс24, #103). */
    hidden: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });

export type ConversationUpdateBody = z.infer<typeof conversationUpdateBodySchema>;

/** Переименование беседы (PATCH /chat/conversations/:id/info, #186): право
 *  changeInfo матрицы (дефолт — владелец и модераторы); переименовываются
 *  группы и каналы — у direct/task/letter название производное. */
export const conversationInfoBodySchema = z.object({
  title: z.string().trim().min(1).max(128),
});
export type ConversationInfoBody = z.infer<typeof conversationInfoBodySchema>;

/** Добавление участников (POST /chat/conversations/:id/members, #186): право
 *  addMembers матрицы (дефолт — любой участник); только группы и каналы —
 *  состав direct/task/letter фиксирован сущностью (#195); уже состоящих и
 *  неизвестных сервер молча пропускает, лимит участников беседы (200) —
 *  точный (перечёт в tx под блокировкой строки). */
export const addConversationMembersBodySchema = z.object({
  userIds: z.array(z.uuid()).min(1).max(100),
});
export type AddConversationMembersBody = z.infer<typeof addConversationMembersBodySchema>;

/** Смена роли участника (PATCH /chat/conversations/:id/members/:userId,
 *  #186): право manageSettings (дефолт — владелец); только группы и каналы
 *  (#195); роль owner этой дорогой не назначается и не снимается (владелец
 *  один — создатель беседы). */
export const updateConversationMemberBodySchema = z.object({
  role: z.enum(['admin', 'member']),
});
export type UpdateConversationMemberBody = z.infer<typeof updateConversationMemberBodySchema>;

/** Пересылка: серверные копии сообщений в целевую беседу (вложения
 *  переиспользуются по ссылке). Комментарий — отдельным сообщением ПЕРЕД
 *  блоком (канон Telegram ShareBox). threadRootId — цель внутри канала:
 *  тред конкретного поста; null/отсутствует — в ленту (новый корень). */
export const forwardMessagesBodySchema = z.object({
  sourceConversationId: z.uuid(),
  messageIds: z.array(z.uuid()).min(1).max(100),
  comment: z.string().trim().max(MESSAGE_TEXT_MAX_LENGTH).optional(),
  commentFormat: messageTextFormatSchema.optional(),
  threadRootId: z.uuid().nullable().optional(),
});
export type ForwardMessagesBody = z.infer<typeof forwardMessagesBodySchema>;
