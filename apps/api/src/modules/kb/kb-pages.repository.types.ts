import { kbSpaceAccessSelect, type KbSpaceAccessRecord } from './kb-access.repository.js';

/**
 * Типы строк и Prisma-селекторы репозитория `KbPagesRepository` (#1208).
 * Вынесены в отдельный файл для соблюдения лимита I5 (≤ 300 строк).
 */

/** Запись узла дерева БЗ для списков и навигации. */
export interface KbTreeNodeRow {
  id: string;
  spaceId: string;
  parentId: string | null;
  kind: string;
  title: string;
  status: string;
  sortOrder: number;
  isPinned: boolean;
  curatorId: string | null;
  authorId: string;
  version: number;
  updatedAt: Date;
}

/** Полная запись страницы/папки вместе с данными базы знаний и привязанными файлами. */
export interface KbPageRow {
  id: string;
  spaceId: string;
  parentId: string | null;
  kind: string;
  title: string;
  contentMarkdown: string;
  contentSha: string;
  status: string;
  sortOrder: number;
  isPinned: boolean;
  curatorId: string | null;
  version: number;
  authorId: string;
  updatedById: string;
  publishedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  space: KbSpaceAccessRecord;
  files: { fileId: string; createdAt: Date }[];
}

/** Запись ревизии страницы из `kb_page_revisions`. */
export interface KbRevisionRow {
  id: string;
  pageId: string;
  version: number;
  title: string;
  contentMarkdown: string;
  status: string;
  changeNote: string | null;
  authorId: string;
  createdAt: Date;
}

/** Облегчённая запись ревизии для списка истории (#1431): без тяжёлого тела Markdown. */
export type KbRevisionSummaryRow = Omit<KbRevisionRow, 'contentMarkdown'>;

/** Строка результата полнотекстового поиска по базе знаний (`searchInSpace`). */
export interface KbSpaceSearchRow {
  id: string;
  title: string;
  contentMarkdown: string;
  status: string;
  updatedAt: Date;
}

/** Проекция истории ревизий без `contentMarkdown` (#1431). */
export const kbRevisionSummarySelect = {
  id: true,
  pageId: true,
  version: true,
  title: true,
  status: true,
  changeNote: true,
  authorId: true,
  createdAt: true,
} as const;

/** Выборка всех полей страницы с базой знаний и привязками файлов. */
export const pageDetailSelect = {
  id: true,
  spaceId: true,
  parentId: true,
  kind: true,
  title: true,
  contentMarkdown: true,
  contentSha: true,
  status: true,
  sortOrder: true,
  isPinned: true,
  curatorId: true,
  version: true,
  authorId: true,
  updatedById: true,
  publishedAt: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  space: { select: kbSpaceAccessSelect },
  files: { select: { fileId: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
} as const;

/** Входные поля для создания узла БЗ и его стартовой ревизии `v1`. */
export interface CreateKbPageRowData {
  spaceId: string;
  parentId: string | null;
  kind: 'folder' | 'page';
  title: string;
  contentMarkdown: string;
  contentSha: string;
  status: 'draft' | 'published';
  sortOrder: number;
  isPinned: boolean;
  curatorId: string | null;
  authorId: string;
  publishedAt: Date | null;
}

/** Патч обновления полей страницы/папки в `kb_pages`. */
export interface UpdateKbPageRowPatch {
  title?: string;
  contentMarkdown?: string;
  contentSha?: string;
  status?: string;
  isPinned?: boolean;
  curatorId?: string | null;
  parentId?: string | null;
  sortOrder?: number;
  version?: number;
  updatedById: string;
  publishedAt?: Date | null;
  archivedAt?: Date | null;
}

/** Данные новой ревизии при сохранении версии в `kb_page_revisions`. */
export interface CreateKbRevisionRowData {
  version: number;
  title: string;
  contentMarkdown: string;
  status: string;
  changeNote: string | null;
  authorId: string;
}
