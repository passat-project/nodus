import { Injectable } from '@nestjs/common';
import { extractMarkdownToc, extractPlainTextFromMarkdown } from '@nodus/contracts';

import { PrismaService } from '../../core/database/prisma.service.js';
import {
  SEARCH_SOURCE_LIMITS,
  type SearchScanCursor,
  type SearchScanPage,
  type SearchSourceDocument,
  type SearchSourceProvider,
} from '../../core/ports/search-source.port.js';
import { buildBreadcrumbsForNode, formatPathLabel, type KbPathNode } from './kb-content.utils.js';

/** Выборка страницы БЗ для построения строки поисковой проекции. */
const searchPageSelect = {
  id: true,
  spaceId: true,
  kind: true,
  title: true,
  contentMarkdown: true,
  status: true,
  authorId: true,
  createdAt: true,
  updatedAt: true,
  space: {
    select: {
      id: true,
      kind: true,
      projectId: true,
      archivedAt: true,
    },
  },
} as const;

type SearchPageRow = {
  id: string;
  spaceId: string;
  kind: string;
  title: string;
  contentMarkdown: string;
  status: string;
  authorId: string;
  createdAt: Date;
  updatedAt: Date;
  space: {
    id: string;
    kind: string;
    projectId: string | null;
    archivedAt: Date | null;
  };
};

/**
 * Источник поисковой проекции `search_documents` для статей модуля «База знаний» (#1208, ADR-0052).
 *
 * Индексирует ТОЛЬКО опубликованные статьи (`kind = 'page' AND status = 'published'`)
 * в активных (неархивных) базах знаний. Черновики, архивные статьи, папки и удалённые узлы
 * отдаются как tombstone `deleted: true`.
 */
@Injectable()
export class KbSearchSourceProvider implements SearchSourceProvider {
  /** Маркер типа источника для `SearchSourceRegistry` (`DiscoveryService`). */
  static readonly searchSourceType = 'kb_page' as const;
  readonly searchSourceType = KbSearchSourceProvider.searchSourceType;

  constructor(private readonly prisma: PrismaService) {}

  /** Загружает указанные страницы БЗ по ID для точечной переиндексации. */
  async load(ids: string[]): Promise<SearchSourceDocument[]> {
    if (ids.length === 0) return [];
    const uniqueIds = [...new Set(ids)];
    const rows = await this.prisma.kbPage.findMany({
      where: { id: { in: uniqueIds } },
      select: searchPageSelect,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const activeRows = rows.filter((row) => this.isIndexable(row));
    const trees = await this.loadTreesBySpaceIds(activeRows.map((row) => row.spaceId));

    const docs: SearchSourceDocument[] = [];
    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row || !this.isIndexable(row)) {
        docs.push({
          type: 'kb_page',
          id,
          deleted: true,
          sourceUpdatedAt: row?.updatedAt ?? new Date(),
        });
        continue;
      }
      docs.push(this.toSearchRow(row, trees.get(row.spaceId)));
    }
    return docs;
  }

  /** Полный проход по опубликованным статьям БЗ для команды `pnpm search:reindex`. */
  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    const rows = await this.prisma.kbPage.findMany({
      where: {
        kind: 'page',
        status: 'published',
        space: { archivedAt: null },
        ...(after
          ? {
              OR: [
                { updatedAt: { gt: after.sourceUpdatedAt } },
                { updatedAt: after.sourceUpdatedAt, id: { gt: after.id } },
              ],
            }
          : {}),
      },
      select: searchPageSelect,
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const trees = await this.loadTreesBySpaceIds(pageRows.map((row) => row.spaceId));
    const docs = pageRows.map((row) => this.toSearchRow(row, trees.get(row.spaceId)));
    const last = pageRows[pageRows.length - 1];

    return {
      rows: docs,
      next: hasMore && last ? { sourceUpdatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  /** Возвращает актуальные документы (или tombstones) для всех статей указанной базы знаний. */
  async loadBySpace(spaceId: string): Promise<SearchSourceDocument[]> {
    const rows = await this.prisma.kbPage.findMany({
      where: { spaceId, kind: 'page' },
      select: searchPageSelect,
    });
    if (rows.length === 0) return [];
    const activeRows = rows.filter((row) => this.isIndexable(row));
    const trees = await this.loadTreesBySpaceIds(activeRows.length > 0 ? [spaceId] : []);

    return rows.map((row) => {
      if (!this.isIndexable(row)) {
        return {
          type: 'kb_page',
          id: row.id,
          deleted: true,
          sourceUpdatedAt: row.updatedAt,
        };
      }
      return this.toSearchRow(row, trees.get(row.spaceId));
    });
  }

  /** Определяет, должна ли страница попадать в индекс единого поиска. */
  private isIndexable(row: SearchPageRow): boolean {
    return row.kind === 'page' && row.status === 'published' && row.space.archivedAt === null;
  }

  /** Преобразует опубликованную статью БЗ в строку поисковой проекции `SearchSourceRow`. */
  private toSearchRow(
    row: SearchPageRow,
    treeById: ReadonlyMap<string, KbPathNode> | undefined,
  ): SearchSourceDocument {
    const pathLabel = treeById ? formatPathLabel(buildBreadcrumbsForNode(row.id, treeById)) : '';
    const headings = extractMarkdownToc(row.contentMarkdown)
      .map((item) => item.title)
      .join(' ');
    const plainBody = extractPlainTextFromMarkdown(row.contentMarkdown).slice(
      0,
      SEARCH_SOURCE_LIMITS.body,
    );
    const keywords = [pathLabel, headings].filter(Boolean).join(' ').slice(0, 1_000);

    return {
      type: 'kb_page',
      id: row.id,
      title: row.title.slice(0, SEARCH_SOURCE_LIMITS.title),
      body: plainBody,
      keywords,
      projectId: row.space.projectId,
      spaceId: row.spaceId,
      conversationId: null,
      counterpartyId: null,
      authorId: row.authorId,
      participantIds: [],
      confidential: false,
      registered: true,
      aclKind: 'kb',
      payload: {
        spaceId: row.spaceId,
        spaceKind: row.space.kind,
        projectId: row.space.projectId,
        pathLabel,
      },
      sourceCreatedAt: row.createdAt,
      sourceUpdatedAt: row.updatedAt,
    };
  }

  /** Загружает плоские карты узлов дерева для пачки баз знаний (без N+1). */
  private async loadTreesBySpaceIds(
    spaceIds: readonly string[],
  ): Promise<Map<string, Map<string, KbPathNode>>> {
    const unique = [...new Set(spaceIds)];
    const result = new Map<string, Map<string, KbPathNode>>();
    if (unique.length === 0) return result;

    const nodes = await this.prisma.kbPage.findMany({
      where: { spaceId: { in: unique } },
      select: { id: true, spaceId: true, parentId: true, kind: true, title: true },
    });
    for (const node of nodes) {
      let byId = result.get(node.spaceId);
      if (!byId) {
        byId = new Map();
        result.set(node.spaceId, byId);
      }
      byId.set(node.id, node);
    }
    return result;
  }
}
