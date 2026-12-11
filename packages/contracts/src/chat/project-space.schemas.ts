import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import { nodeKindIconSchema } from '../projects/node-kind.schemas.js';
import { projectColorSchema } from '../projects/project-primitives.schemas.js';
import { processTypeIconSchema } from '../workflows/process-type.schemas.js';
import { unreadBucketsSchema } from './unread-buckets.schemas.js';

/**
 * Контракты пространства проекта в мессенджере (#456): вкладка «Проекты»,
 * общая «Лента» объекта, ленивые чаты папок (`project_node`), подписка
 * «Следить» и сводка папок с перепиской.
 */

/** Краткая ссылка на папку структуры проекта в контексте её беседы (`project_node`). */
export const projectNodeChatRefSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string().min(1),
  code: z.string().nullable(),
  kindIcon: nodeKindIconSchema.nullable().optional(),
  kindColor: projectColorSchema.nullable().optional(),
  kindName: z.string().nullable().optional(),
});
export type ProjectNodeChatRef = z.infer<typeof projectNodeChatRefSchema>;

/** Переключение подписки «Следить» для беседы папки (`POST /chat/conversations/:id/follow`). */
export const followConversationBodySchema = z.object({
  following: z.boolean(),
});
export type FollowConversationBody = z.infer<typeof followConversationBodySchema>;

export const followConversationResultSchema = z.object({
  following: z.boolean(),
});
export type FollowConversationResult = z.infer<typeof followConversationResultSchema>;

/** Тип источника карточки в общей «Ленте» проекта и превью строки проекта. */
export const projectFeedCardKindSchema = z.enum([
  'channel_post',
  'project_chat',
  'project_node',
  'task',
  'letter',
]);
export type ProjectFeedCardKind = z.infer<typeof projectFeedCardKindSchema>;

/** Короткое превью последней живой активности проекта для строки вкладки «Проекты». */
export const projectMessengerPreviewSchema = z.object({
  branchKind: projectFeedCardKindSchema,
  branchTitle: z.string(),
  authorName: z.string(),
  text: z.string(),
});
export type ProjectMessengerPreview = z.infer<typeof projectMessengerPreviewSchema>;

/** Строка списка вкладки «Проекты» в мессенджере (`GET /chat/projects`). */
export const projectMessengerItemSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  code: z.string().nullable(),
  color: projectColorSchema,
  /** Значок типа проекта из реестра `processTypeIconSchema` (#456). */
  icon: processTypeIconSchema.optional(),
  /** Проект завершён или в архиве: скрывается при нуле непрочитанных. */
  closed: z.boolean(),
  /** У проекта есть хотя бы одна папка в структуре (скрывает вкладку «Папки» при false). */
  hasFolders: z.boolean(),
  pinned: z.boolean(),
  muted: z.boolean(),
  unread: unreadBucketsSchema,
  lastActivityAt: z.iso.datetime().nullable(),
  lastPreview: projectMessengerPreviewSchema.nullable(),
});
export type ProjectMessengerItem = z.infer<typeof projectMessengerItemSchema>;

/** Параметры списка проектов мессенджера (`GET /chat/projects`). */
export const listProjectMessengerQuerySchema = cursorQuerySchema.extend({
  search: z.string().trim().min(1).max(128).optional(),
  /** Показать завершённые/архивные проекты с нулём непрочитанных. */
  includeClosed: z.coerce.boolean().optional().default(false),
});
export type ListProjectMessengerQuery = z.infer<typeof listProjectMessengerQuerySchema>;

/** Настройка закрепления и звука проекта в мессенджере (`PATCH /chat/projects/:projectId`). */
export const patchProjectMessengerBodySchema = z
  .object({
    pinned: z.boolean().optional(),
    muted: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type PatchProjectMessengerBody = z.infer<typeof patchProjectMessengerBodySchema>;

export const patchProjectMessengerResultSchema = z.object({
  pinned: z.boolean(),
  muted: z.boolean(),
});
export type PatchProjectMessengerResult = z.infer<typeof patchProjectMessengerResultSchema>;

/** Компактное сообщение внутри превью карточки «Ленты» проекта (≤ 2 штук). */
export const feedPreviewMessageSchema = z.object({
  id: z.uuid(),
  seq: z.number().int().positive(),
  author: userRefSchema,
  text: z.string(),
  createdAt: z.iso.datetime(),
  hasAttachments: z.boolean(),
  attachmentKind: z.enum(['image', 'video', 'voice', 'file', 'sticker']).nullable().optional(),
  urgent: z.boolean().optional(),
  isPoll: z.boolean().optional(),
});
export type FeedPreviewMessage = z.infer<typeof feedPreviewMessageSchema>;

/** Визуальные метаданные вида папки для карточки «Ленты» типа `project_node`. */
export const feedNodeKindRefSchema = z.object({
  icon: nodeKindIconSchema,
  color: projectColorSchema,
  name: z.string().min(1),
});
export type FeedNodeKindRef = z.infer<typeof feedNodeKindRefSchema>;

/**
 * Карточка общей «Ленты» проекта (`GET /chat/projects/:projectId/feed`):
 * ровно 1 ветка (пост Канала, Общий чат, папка, задача или письмо) = 1 компактная карточка.
 */
export const projectFeedCardSchema = z.object({
  /** Для `channel_post` — `rootMessageId`, для остальных веток — `conversationId`. */
  id: z.uuid(),
  kind: projectFeedCardKindSchema,
  /** Идентификатор беседы (для открытия правой панели и автопрочтения постов Канала). */
  conversationId: z.uuid(),
  /** Корневое сообщение поста Канала (только `channel_post`, открывает `ThreadPane`). */
  rootMessageId: z.uuid().nullable().optional(),
  /** Порядковый `seq` корневого поста Канала для квитанции `useFeedViewportRead`. */
  rootSeq: z.number().int().positive().nullable().optional(),
  title: z.string().min(1),
  /** Идентификатор связанной сущности (`taskId` / `letterId` / `nodeId`). */
  entityId: z.uuid().nullable().optional(),
  /** Короткий номер задачи/письма или код папки для метки в шапке карточки. */
  entityNumber: z.string().nullable().optional(),
  /** Отображаемое имя статуса задачи/письма (например, «В работе», «Завершена»). */
  entityStatus: z.string().nullable().optional(),
  entityClosed: z.boolean().optional(),
  nodeKind: feedNodeKindRefSchema.nullable().optional(),
  /** Ось сортировки `ASC` (свежее внизу) и курсора назад `(at, id)`. */
  at: z.iso.datetime(),
  /** Не более 2 сообщений в превью карточки (в порядке `ASC`). */
  previewMessages: z.array(feedPreviewMessageSchema).max(2),
  /** Сколько живых сообщений скрыто за превью («Ещё N сообщений в обсуждении»). */
  hiddenCount: z.number().int().min(0),
  /** Для `channel_post` — число ответов треда; для остальных — всего живых сообщений. */
  totalRepliesCount: z.number().int().min(0),
  /** До 3 уникальных авторов последних живых сообщений ветки. */
  participants: z.array(userRefSchema).max(3),
  /** Текущий пользователь состоит в ветке (у чужих неконфиденциальных задач `false`). */
  isMember: z.boolean(),
  /** Включено ли отслеживание (для папок `project_node` и наблюдаемых веток). */
  following: z.boolean(),
  /** Доступно ли самостоятельное присоединение к обсуждению (`POST /join`). */
  canJoin: z.boolean(),
  /** Личные непрочитанные по ветке (строго нули при `!isMember || !following`). */
  unread: unreadBucketsSchema,
});
export type ProjectFeedCard = z.infer<typeof projectFeedCardSchema>;

/** Запрос страницы общей «Ленты» проекта (`GET /chat/projects/:projectId/feed`). */
export const listProjectFeedQuerySchema = cursorQuerySchema;
export type ListProjectFeedQuery = z.infer<typeof listProjectFeedQuerySchema>;

/** Сводка по одной живой папке проекта (`GET /chat/projects/:projectId/nodes-summary`). */
export const projectNodeSummaryItemSchema = z.object({
  nodeId: z.uuid(),
  conversationId: z.uuid(),
  unread: unreadBucketsSchema,
  lastActivityAt: z.iso.datetime().nullable(),
  messageCount: z.number().int().min(0),
  following: z.boolean(),
});
export type ProjectNodeSummaryItem = z.infer<typeof projectNodeSummaryItemSchema>;

export const projectNodesSummarySchema = z.object({
  items: z.array(projectNodeSummaryItemSchema),
});
export type ProjectNodesSummary = z.infer<typeof projectNodesSummarySchema>;
