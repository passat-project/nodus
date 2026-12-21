import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { escapeLikePattern } from '../../core/database/like-pattern.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  kbRevisionSummarySelect,
  pageDetailSelect,
  type CreateKbPageRowData,
  type CreateKbRevisionRowData,
  type KbPageRow,
  type KbRevisionRow,
  type KbRevisionSummaryRow,
  type KbSpaceSearchRow,
  type KbTreeNodeRow,
  type UpdateKbPageRowPatch,
} from './kb-pages.repository.types.js';

export type {
  KbPageRow,
  KbRevisionRow,
  KbRevisionSummaryRow,
  KbTreeNodeRow,
} from './kb-pages.repository.types.js';

/** Элемент цепочки предков узла дерева БЗ. */
type KbAncestorRow = {
  id: string;
  parentId: string | null;
  kind: string;
  title: string;
  status: string;
  authorId: string;
};

/**
 * Единственная точка доступа к таблицам `kb_pages`, `kb_page_revisions` и `kb_page_files` (#1208).
 */
@Injectable()
export class KbPagesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Захватывает транзакционную advisory-блокировку дерева конкретной базы знаний. */
  async lockSpaceTree(tx: TransactionClient, spaceId: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('kb_tree:' || ${spaceId}))`,
    );
  }

  /** Блокирует строку страницы (`SELECT ... FOR UPDATE`) для сериализации правок и проверки версии. */
  async lockPage(
    tx: TransactionClient,
    pageId: string,
  ): Promise<{
    id: string;
    status: string;
    version: number;
    updatedById: string;
    updatedAt: Date;
  } | null> {
    const rows = await tx.$queryRaw<
      { id: string; status: string; version: number; updated_by_id: string; updated_at: Date }[]
    >(
      Prisma.sql`SELECT id, status, version, updated_by_id, updated_at FROM kb_pages WHERE id = ${pageId}::uuid FOR UPDATE`,
    );
    const row = rows[0];
    return row
      ? {
          id: row.id,
          status: row.status,
          version: row.version,
          updatedById: row.updated_by_id,
          updatedAt: row.updated_at,
        }
      : null;
  }

  /** Загружает плоский список узлов дерева базы знаний (сортировка: `sortOrder ASC, title ASC`). */
  async listTree(
    spaceId: string,
    includeArchived: boolean,
    tx?: TransactionClient,
  ): Promise<KbTreeNodeRow[]> {
    return (tx ?? this.prisma).kbPage.findMany({
      where: {
        spaceId,
        ...(includeArchived ? {} : { status: { not: 'archived' } }),
      },
      select: {
        id: true,
        spaceId: true,
        parentId: true,
        kind: true,
        title: true,
        status: true,
        sortOrder: true,
        isPinned: true,
        curatorId: true,
        authorId: true,
        version: true,
        updatedAt: true,
      },
      orderBy: [{ sortOrder: 'asc' }, { title: 'asc' }, { id: 'asc' }],
    });
  }

  /** Загружает полную запись страницы/папки по ID вместе с базой и файлами. */
  async findById(pageId: string, tx?: TransactionClient): Promise<KbPageRow | null> {
    return (tx ?? this.prisma).kbPage.findUnique({
      where: { id: pageId },
      select: pageDetailSelect,
    });
  }

  /** Считает общее число узлов (папок и статей) в базе знаний для проверки лимита 2000. */
  async countInSpace(spaceId: string, tx?: TransactionClient): Promise<number> {
    return (tx ?? this.prisma).kbPage.count({ where: { spaceId } });
  }

  /** Возвращает количество прямых детей узла (для запрета удаления непустого узла). */
  async countChildren(pageId: string, tx?: TransactionClient): Promise<number> {
    return (tx ?? this.prisma).kbPage.count({ where: { parentId: pageId } });
  }

  /** Возвращает ID всех сиблингов в порядке `sortOrder ASC, id ASC`. */
  async listSiblingIds(
    tx: TransactionClient,
    spaceId: string,
    parentId: string | null,
  ): Promise<string[]> {
    const rows = await tx.kbPage.findMany({
      where: { spaceId, parentId },
      select: { id: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => row.id);
  }

  /** Плотно перенумеровывает `sort_order` сиблингов `0..N-1` в транзакции. */
  async rewriteSortOrder(tx: TransactionClient, orderedIds: readonly string[]): Promise<void> {
    for (let index = 0; index < orderedIds.length; index++) {
      await tx.kbPage.update({
        where: { id: orderedIds[index] },
        data: { sortOrder: index },
      });
    }
  }

  /**
   * Рекурсивным CTE возвращает все узлы поддерева начиная с `rootId` (включая корень)
   * и их относительную глубину (`offset >= 0`) для проверки цикла, глубины и массовой архивации.
   */
  async subtreeWithDepth(
    tx: TransactionClient,
    rootId: string,
  ): Promise<{ id: string; depthOffset: number; status: string }[]> {
    return tx.$queryRaw<{ id: string; depthOffset: number; status: string }[]>(Prisma.sql`
      WITH RECURSIVE tree(id, depth_offset, status, visited) AS (
        SELECT p.id, 0, p.status, ARRAY[p.id]
        FROM kb_pages p
        WHERE p.id = ${rootId}::uuid
        UNION ALL
        SELECT c.id, t.depth_offset + 1, c.status, t.visited || c.id
        FROM kb_pages c
        JOIN tree t ON c.parent_id = t.id
        WHERE t.depth_offset < 32 AND NOT (c.id = ANY(t.visited))
      )
      SELECT id, depth_offset AS "depthOffset", status FROM tree
    `);
  }

  /**
   * Рекурсивным CTE поднимается от `nodeId` вверх к корню базы знаний (включая сам `nodeId`).
   * Используется для проверки циклов, глубины вставки, видимости предков и построения крошек.
   */
  async ancestorChain(nodeId: string, tx?: TransactionClient): Promise<KbAncestorRow[]> {
    return (tx ?? this.prisma).$queryRaw<KbAncestorRow[]>(Prisma.sql`
      WITH RECURSIVE chain(id, parent_id, kind, title, status, author_id, depth, visited) AS (
        SELECT p.id, p.parent_id, p.kind, p.title, p.status, p.author_id, 0, ARRAY[p.id]
        FROM kb_pages p
        WHERE p.id = ${nodeId}::uuid
        UNION ALL
        SELECT a.id, a.parent_id, a.kind, a.title, a.status, a.author_id, c.depth + 1, c.visited || a.id
        FROM kb_pages a
        JOIN chain c ON a.id = c.parent_id
        WHERE c.depth < 32 AND NOT (a.id = ANY(c.visited))
      )
      SELECT id, parent_id AS "parentId", kind, title, status, author_id AS "authorId"
      FROM chain
      ORDER BY depth ASC
    `);
  }

  /** Создаёт страницу/папку и её первую ревизию `v1` атомарно в транзакции. */
  async createWithRevision(tx: TransactionClient, data: CreateKbPageRowData): Promise<KbPageRow> {
    const id = randomUUID();
    const created = await tx.kbPage.create({
      data: {
        id,
        spaceId: data.spaceId,
        parentId: data.parentId,
        kind: data.kind,
        title: data.title,
        contentMarkdown: data.contentMarkdown,
        contentSha: data.contentSha,
        status: data.status,
        sortOrder: data.sortOrder,
        isPinned: data.isPinned,
        curatorId: data.curatorId,
        version: 1,
        authorId: data.authorId,
        updatedById: data.authorId,
        publishedAt: data.publishedAt,
      },
      select: pageDetailSelect,
    });

    await tx.kbPageRevision.create({
      data: {
        id: randomUUID(),
        pageId: id,
        version: 1,
        title: data.title,
        contentMarkdown: data.contentMarkdown,
        status: data.status,
        changeNote: null,
        authorId: data.authorId,
      },
    });
    return created;
  }

  /** Обновляет страницу и при необходимости записывает новую версию в `kb_page_revisions`. */
  async updateWithOptionalRevision(
    tx: TransactionClient,
    pageId: string,
    patch: UpdateKbPageRowPatch,
    revision?: CreateKbRevisionRowData,
  ): Promise<KbPageRow> {
    const updated = await tx.kbPage.update({
      where: { id: pageId },
      data: patch,
      select: pageDetailSelect,
    });
    if (revision) {
      await tx.kbPageRevision.create({
        data: { id: randomUUID(), pageId, ...revision },
      });
    }
    return updated;
  }

  /** Массово архивирует узлы `ids` внутри транзакции. */
  async archiveMany(tx: TransactionClient, ids: readonly string[], actorId: string): Promise<void> {
    if (ids.length === 0) return;
    await tx.kbPage.updateMany({
      where: { id: { in: [...ids] } },
      data: { status: 'archived', archivedAt: new Date(), updatedById: actorId },
    });
  }

  /** Удаляет узел дерева по ID. */
  async deleteById(tx: TransactionClient, pageId: string): Promise<void> {
    await tx.kbPage.delete({ where: { id: pageId } });
  }

  /** Возвращает список ревизий страницы (сначала самые свежие, до 100 записей, без тела Markdown, #1431). */
  listRevisions(pageId: string, limit = 100): Promise<KbRevisionSummaryRow[]> {
    return this.prisma.kbPageRevision.findMany({
      where: { pageId },
      select: kbRevisionSummarySelect,
      orderBy: { version: 'desc' },
      take: limit,
    });
  }

  /** Находит конкретную ревизию страницы по номеру версии. */
  findRevision(pageId: string, version: number): Promise<KbRevisionRow | null> {
    return this.prisma.kbPageRevision.findUnique({
      where: { pageId_version: { pageId, version } },
    });
  }

  /** Считает привязанные к странице файлы (для лимита 100 файлов). */
  countPageFiles(pageId: string, tx?: TransactionClient): Promise<number> {
    return (tx ?? this.prisma).kbPageFile.count({ where: { pageId } });
  }

  /** Привязывает загруженный файл к странице в `kb_page_files`. */
  attachFile(tx: TransactionClient, pageId: string, fileId: string, uploadedById: string) {
    return tx.kbPageFile.create({
      data: { pageId, fileId, uploadedById },
      select: { createdAt: true },
    });
  }

  /** Отвязывает файл от страницы; возвращает число удалённых связей. */
  async detachFile(tx: TransactionClient, pageId: string, fileId: string): Promise<number> {
    return (await tx.kbPageFile.deleteMany({ where: { pageId, fileId } })).count;
  }

  /** Считает оставшиеся привязки файла в `kb_page_files` (для безопасного удаления из `FILE_STORAGE`). */
  countFileBindings(tx: TransactionClient, fileId: string): Promise<number> {
    return tx.kbPageFile.count({ where: { fileId } });
  }

  /** Возвращает ID всех файлов, привязанных к странице (перед её физическим удалением). */
  async listPageFileIds(tx: TransactionClient, pageId: string): Promise<string[]> {
    const rows = await tx.kbPageFile.findMany({ where: { pageId }, select: { fileId: true } });
    return rows.map((row) => row.fileId);
  }

  /** Возвращает ID файлов страницы, которые не привязаны ни к одной другой странице БЗ (#1709). */
  async listExclusivePageFileIds(pageId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ fileId: string }[]>(Prisma.sql`
      SELECT f.file_id AS "fileId" FROM kb_page_files f
      WHERE f.page_id = ${pageId}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM kb_page_files o WHERE o.file_id = f.file_id AND o.page_id <> ${pageId}::uuid
        )
    `);
    return rows.map((row) => row.fileId);
  }

  /** Возвращает множество `fileId` из `fileIds`, у которых остались привязки к другим страницам БЗ. */
  async findBoundFileIds(tx: TransactionClient, fileIds: readonly string[]): Promise<Set<string>> {
    if (fileIds.length === 0) return new Set();
    const rows = await tx.kbPageFile.findMany({
      where: { fileId: { in: [...fileIds] } },
      select: { fileId: true },
    });
    return new Set(rows.map((row) => row.fileId));
  }

  /** Ищет статьи (`kind = 'page'`) внутри одной базы знаний с ранжированием по заголовку. */
  async searchInSpace(
    spaceId: string,
    query: string,
    includeDrafts: boolean,
    actorId: string,
    limit: number,
  ): Promise<KbSpaceSearchRow[]> {
    const pattern = `%${escapeLikePattern(query.trim())}%`;
    const statusFilter = includeDrafts
      ? Prisma.sql`status IN ('published', 'draft')`
      : Prisma.sql`(status = 'published' OR (status = 'draft' AND author_id = ${actorId}::uuid))`;
    return this.prisma.$queryRaw<KbSpaceSearchRow[]>(Prisma.sql`
      SELECT id, title, content_markdown AS "contentMarkdown", status, updated_at AS "updatedAt"
      FROM kb_pages
      WHERE space_id = ${spaceId}::uuid AND kind = 'page' AND ${statusFilter}
        AND (title ILIKE ${pattern} ESCAPE '\\' OR content_markdown ILIKE ${pattern} ESCAPE '\\')
      ORDER BY CASE WHEN title ILIKE ${pattern} ESCAPE '\\' THEN 0 ELSE 1 END, updated_at DESC, id DESC
      LIMIT ${limit}
    `);
  }
}
