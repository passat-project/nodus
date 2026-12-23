import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';
import {
  KB_LIMITS,
  kbPageKindSchema,
  kbPageMutableStatusSchema,
  kbPageStatusSchema,
  kbSpaceKindSchema,
} from './kb-primitives.schemas.js';
import { kbSpaceAccessStateSchema } from './kb-space.schemas.js';

/**
 * Схемы дерева страниц/папок, статьи, ревизий, вложений и поиска внутри базы (#1208, ADR-0059).
 */

/** Узел дерева базы знаний (`GET /api/v1/kb/spaces/:spaceId/tree`). */
export const kbTreeItemSchema = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  parentId: z.uuid().nullable(),
  kind: kbPageKindSchema,
  title: z.string(),
  status: kbPageStatusSchema,
  sortOrder: z.number().int().nonnegative(),
  isPinned: z.boolean(),
  curatorId: z.uuid().nullable(),
  version: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});
export type KbTreeItem = z.infer<typeof kbTreeItemSchema>;

/** Ответ дерева узлов базы знаний. */
export const kbTreeResponseSchema = z.object({
  spaceId: z.uuid(),
  items: z.array(kbTreeItemSchema),
});
export type KbTreeResponse = z.infer<typeof kbTreeResponseSchema>;

/** Query-параметры запроса дерева базы знаний. */
export const kbTreeQuerySchema = z.object({
  includeArchived: z
    .preprocess((value) => value === 'true' || value === true, z.boolean())
    .default(false),
});
export type KbTreeQuery = z.infer<typeof kbTreeQuerySchema>;

/** Элемент хлебных крошек пути до статьи. */
export const kbPageBreadcrumbSchema = z.object({
  id: z.uuid(),
  kind: kbPageKindSchema,
  title: z.string(),
});
export type KbPageBreadcrumb = z.infer<typeof kbPageBreadcrumbSchema>;

/** Привязанный к статье файл (изображение или вложение) со свежей подписанной ссылкой. */
export const kbPageAttachmentSchema = z.object({
  fileId: z.uuid(),
  /** Стабильный маркер для вставки в Markdown (`nodus-file://<fileId>`). */
  token: z.string(),
  name: z.string(),
  mime: z.string(),
  size: z.number().int().nonnegative(),
  /** Подписанный URL отдачи файла (`/api/v1/files/:id/content?exp=...&sig=...`). */
  url: z.string(),
  createdAt: z.iso.datetime(),
});
export type KbPageAttachment = z.infer<typeof kbPageAttachmentSchema>;

/** Полная карточка страницы/папки (`GET /api/v1/kb/pages/:pageId`). */
export const kbPageDetailSchema = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  spaceName: z.string(),
  spaceKind: kbSpaceKindSchema,
  projectId: z.uuid().nullable(),
  parentId: z.uuid().nullable(),
  kind: kbPageKindSchema,
  title: z.string(),
  contentMarkdown: z.string(),
  contentSha: z.string(),
  status: kbPageStatusSchema,
  sortOrder: z.number().int().nonnegative(),
  isPinned: z.boolean(),
  version: z.number().int().positive(),
  author: userRefSchema.nullable(),
  updatedBy: userRefSchema.nullable(),
  curator: userRefSchema.nullable(),
  breadcrumbs: z.array(kbPageBreadcrumbSchema),
  attachments: z.array(kbPageAttachmentSchema),
  publishedAt: z.iso.datetime().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  access: kbSpaceAccessStateSchema,
});
export type KbPageDetail = z.infer<typeof kbPageDetailSchema>;

/** Тело создания папки или статьи (`POST /api/v1/kb/spaces/:spaceId/pages`). */
export const createKbPageSchema = z
  .object({
    parentId: z.uuid().nullable().optional(),
    kind: kbPageKindSchema.default('page'),
    title: z.string().trim().min(1).max(KB_LIMITS.pageTitleMax),
    contentMarkdown: z.string().max(KB_LIMITS.pageContentMax).default(''),
    status: kbPageMutableStatusSchema.optional(),
    isPinned: z.boolean().default(false),
    curatorId: z.uuid().nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === 'folder' && data.status === 'draft') {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'Folder cannot be created in draft status',
      });
    }
  });
export type CreateKbPageInput = z.infer<typeof createKbPageSchema>;

/** Тело обновления статьи или папки (`PATCH /api/v1/kb/pages/:pageId`). */
export const updateKbPageSchema = z.object({
  title: z.string().trim().min(1).max(KB_LIMITS.pageTitleMax).optional(),
  contentMarkdown: z.string().max(KB_LIMITS.pageContentMax).optional(),
  status: kbPageMutableStatusSchema.optional(),
  isPinned: z.boolean().optional(),
  curatorId: z.uuid().nullable().optional(),
  changeNote: z.string().trim().max(KB_LIMITS.changeNoteMax).nullable().optional(),
  /** Оптимистичная блокировка: сверяется сервером при изменении текста или заголовка. */
  expectedVersion: z.number().int().positive().max(2_147_483_647).optional(),
});
export type UpdateKbPageInput = z.infer<typeof updateKbPageSchema>;

/** Тело перемещения/переупорядочивания узла в дереве (`POST /api/v1/kb/pages/:pageId/move`). */
export const moveKbPageSchema = z.object({
  parentId: z.uuid().nullable(),
  position: z.number().int().min(0).max(2_147_483_647),
});
export type MoveKbPageInput = z.infer<typeof moveKbPageSchema>;

/** Краткая запись версии статьи в истории (`GET /api/v1/kb/pages/:pageId/revisions`). */
export const kbPageRevisionSummarySchema = z.object({
  id: z.uuid(),
  pageId: z.uuid(),
  version: z.number().int().positive(),
  title: z.string(),
  status: kbPageStatusSchema,
  changeNote: z.string().nullable(),
  author: userRefSchema.nullable(),
  createdAt: z.iso.datetime(),
});
export type KbPageRevisionSummary = z.infer<typeof kbPageRevisionSummarySchema>;

/** Список версий статьи. */
export const kbPageRevisionListSchema = z.object({
  items: z.array(kbPageRevisionSummarySchema),
});
export type KbPageRevisionList = z.infer<typeof kbPageRevisionListSchema>;

/** Полная ревизия статьи для предпросмотра и восстановления. */
export const kbPageRevisionDetailSchema = kbPageRevisionSummarySchema.extend({
  contentMarkdown: z.string(),
});
export type KbPageRevisionDetail = z.infer<typeof kbPageRevisionDetailSchema>;

/** Опциональное тело восстановления версии (`POST /api/v1/kb/pages/:pageId/revisions/:version/restore`). */
export const restoreKbRevisionSchema = z
  .object({
    /** Оптимистичная блокировка: сверяется с текущей версией статьи перед откатом. */
    expectedVersion: z.number().int().positive().max(2_147_483_647).optional(),
  })
  .optional();
export type RestoreKbRevisionInput = z.infer<typeof restoreKbRevisionSchema>;

/** Query-параметры поиска внутри одной базы знаний (`GET /api/v1/kb/spaces/:spaceId/search`). */
export const searchKbSpaceQuerySchema = z.object({
  q: z.string().trim().min(KB_LIMITS.searchQueryMin).max(KB_LIMITS.searchQueryMax),
  limit: z.coerce.number().int().min(1).max(KB_LIMITS.searchLimitMax).default(30),
});
export type SearchKbSpaceQuery = z.infer<typeof searchKbSpaceQuerySchema>;

/** Результат поиска статьи внутри открытой базы знаний. */
export const kbSpaceSearchHitSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  status: kbPageStatusSchema,
  pathLabel: z.string(),
  snippet: z.string(),
  updatedAt: z.iso.datetime(),
});
export type KbSpaceSearchHit = z.infer<typeof kbSpaceSearchHitSchema>;

/** Ответ поиска внутри базы знаний. */
export const kbSpaceSearchResponseSchema = z.object({
  items: z.array(kbSpaceSearchHitSchema),
});
export type KbSpaceSearchResponse = z.infer<typeof kbSpaceSearchResponseSchema>;
