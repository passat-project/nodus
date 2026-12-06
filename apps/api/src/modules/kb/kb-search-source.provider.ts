import { Inject, Injectable, Optional } from '@nestjs/common';
import { extractMarkdownToc, extractPlainTextFromMarkdown } from '@nodus/contracts';

import { PrismaService } from '../../core/database/prisma.service.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../core/ports/file-object-reader.port.js';
import { FILE_TEXT_READER, type FileTextReader } from '../../core/ports/file-text-reader.port.js';
import {
  SEARCH_SOURCE_LIMITS,
  type SearchScanCursor,
  type SearchScanPage,
  type SearchSourceDocument,
  type SearchSourceProvider,
} from '../../core/ports/search-source.port.js';
import { buildBreadcrumbsForNode, formatPathLabel, type KbPathNode } from './kb-content.utils.js';

/** Выборка страницы БЗ для построения строки поисковой проекции (включая вложения `#1250`). */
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
  files: { select: { fileId: true } },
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
  files?: readonly { fileId: string }[];
  space: {
    id: string;
    kind: string;
    projectId: string | null;
    archivedAt: Date | null;
  };
};

/** Потолок знаков выдержки вложения статьи БЗ в `search_documents.body`. */
const KB_ATTACHMENT_EXCERPT_CHARS = 1_500;

/** Узел дерева БЗ со статусом для проверки цепочки опубликованных предков в поиске. */
interface KbSearchTreeNode extends KbPathNode {
  status: string;
}

/**
 * Проверяет, что все предки узла `nodeId` в дереве базы знаний имеют статус `published`.
 * Исключает индексацию статей под черновыми/архивными родителями и утечку их названий в `pathLabel`.
 */
function hasOnlyPublishedAncestors(
  nodeId: string,
  treeById: ReadonlyMap<string, KbSearchTreeNode> | undefined,
): boolean {
  if (!treeById) return true;
  const visited = new Set<string>([nodeId]);
  let current = treeById.get(nodeId);
  while (current?.parentId) {
    if (visited.has(current.parentId)) return false;
    visited.add(current.parentId);
    const parent = treeById.get(current.parentId);
    if (!parent || parent.status !== 'published') return false;
    current = parent;
  }
  return true;
}

/**
 * Источник поисковой проекции `search_documents` для статей модуля «База знаний» (#1208, ADR-0052).
 *
 * Индексирует ТОЛЬКО опубликованные статьи (`kind = 'page' AND status = 'published'`)
 * в активных (неархивных) базах знаний, у которых все предки также `published`.
 * Черновики, статьи под черновиками, архивные статьи, папки и удалённые узлы
 * отдаются как tombstone `deleted: true`.
 */
@Injectable()
export class KbSearchSourceProvider implements SearchSourceProvider {
  /** Маркер типа источника для `SearchSourceRegistry` (`DiscoveryService`). */
  static readonly searchSourceType = 'kb_page' as const;
  readonly searchSourceType = KbSearchSourceProvider.searchSourceType;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly files?: FileObjectReader,
    @Optional() @Inject(FILE_TEXT_READER) private readonly fileTexts?: FileTextReader,
  ) {}

  /** Переиндексация опубликованных статей БЗ, к которым прикреплён файл после OCR (#1250). */
  async loadByFile(fileId: string): Promise<SearchSourceDocument[]> {
    const rows = await this.prisma.kbPage.findMany({
      where: { kind: 'page', files: { some: { fileId } } },
      select: searchPageSelect,
    });
    if (rows.length === 0) return [];
    return this.buildDocuments(rows);
  }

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
    const [trees, attachmentsMeta] = await Promise.all([
      this.loadTreesBySpaceIds(activeRows.map((row) => row.spaceId)),
      this.loadAttachmentsMeta(activeRows),
    ]);

    const docs: SearchSourceDocument[] = [];
    for (const id of uniqueIds) {
      const row = byId.get(id);
      const tree = row ? trees.get(row.spaceId) : undefined;
      if (!row || !this.isIndexable(row) || !hasOnlyPublishedAncestors(row.id, tree)) {
        docs.push({
          type: 'kb_page',
          id,
          deleted: true,
          sourceUpdatedAt: row?.updatedAt ?? new Date(),
        });
        continue;
      }
      docs.push(this.toSearchRow(row, tree, attachmentsMeta));
    }
    return docs;
  }

  /**
   * Полный проход по статьям БЗ (`kind = 'page'`) для `pnpm search:reindex`:
   * опубликованные статьи с опубликованными предками идут в индекс, а черновики/архив/ветки под
   * черновиками возвращаются как tombstone `deleted: true` (не прерывая курсор сканирования).
   */
  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    const rows = await this.prisma.kbPage.findMany({
      where: {
        kind: 'page',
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
    const docs = await this.buildDocuments(pageRows);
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
    return this.buildDocuments(rows);
  }

  /** Батчевая сборка поисковых строк и tombstones для списка загруженных страниц БЗ. */
  private async buildDocuments(rows: readonly SearchPageRow[]): Promise<SearchSourceDocument[]> {
    const activeRows = rows.filter((row) => this.isIndexable(row));
    const [trees, attachmentsMeta] = await Promise.all([
      this.loadTreesBySpaceIds(activeRows.map((row) => row.spaceId)),
      this.loadAttachmentsMeta(activeRows),
    ]);
    return rows.map((row): SearchSourceDocument => {
      const tree = trees.get(row.spaceId);
      if (!this.isIndexable(row) || !hasOnlyPublishedAncestors(row.id, tree)) {
        return {
          type: 'kb_page',
          id: row.id,
          deleted: true,
          sourceUpdatedAt: row.updatedAt,
        };
      }
      return this.toSearchRow(row, tree, attachmentsMeta);
    });
  }

  /** Батчево загружает имена и текстовые выдержки вложений через порты модуля `files` (I3/I6). */
  private async loadAttachmentsMeta(rows: readonly SearchPageRow[]): Promise<{
    names: ReadonlyMap<string, string>;
    excerpts: ReadonlyMap<string, string>;
  }> {
    const fileIds = [
      ...new Set(rows.flatMap((row) => (row.files ?? []).map((entry) => entry.fileId))),
    ];
    if (fileIds.length === 0) {
      return { names: new Map(), excerpts: new Map() };
    }
    const [refs, excerptRows] = await Promise.all([
      this.files ? this.files.refs(fileIds) : Promise.resolve([]),
      this.fileTexts
        ? this.fileTexts.excerpts(fileIds, KB_ATTACHMENT_EXCERPT_CHARS)
        : Promise.resolve([]),
    ]);
    return {
      names: new Map(refs.map((file) => [file.id, file.name])),
      excerpts: new Map(excerptRows.map((entry) => [entry.fileId, entry.excerpt])),
    };
  }

  /** Определяет, должна ли страница попадать в индекс единого поиска. */
  private isIndexable(row: SearchPageRow): boolean {
    return row.kind === 'page' && row.status === 'published' && row.space.archivedAt === null;
  }

  /** Преобразует опубликованную статью БЗ в строку поисковой проекции `SearchSourceRow`. */
  private toSearchRow(
    row: SearchPageRow,
    treeById: ReadonlyMap<string, KbPathNode> | undefined,
    attachmentsMeta: {
      names: ReadonlyMap<string, string>;
      excerpts: ReadonlyMap<string, string>;
    },
  ): SearchSourceDocument {
    const pathLabel = treeById ? formatPathLabel(buildBreadcrumbsForNode(row.id, treeById)) : '';
    const headings = extractMarkdownToc(row.contentMarkdown)
      .map((item) => item.title)
      .join(' ');
    const attachmentFileIds = [...new Set((row.files ?? []).map((entry) => entry.fileId))];
    const fileNames = attachmentFileIds
      .map((id) => attachmentsMeta.names.get(id))
      .filter((name): name is string => Boolean(name));
    const attachmentTexts = attachmentFileIds
      .map((id) => attachmentsMeta.excerpts.get(id))
      .filter((text): text is string => Boolean(text));
    const safeCut = (value: string, max: number): string => {
      if (value.length <= max) return value;
      const end =
        max > 0 && value.charCodeAt(max - 1) >= 0xd800 && value.charCodeAt(max - 1) <= 0xdbff
          ? max - 1
          : max;
      return value.slice(0, end);
    };
    const plainBody = safeCut(
      [extractPlainTextFromMarkdown(row.contentMarkdown), ...fileNames, ...attachmentTexts]
        .filter(Boolean)
        .join('\n'),
      SEARCH_SOURCE_LIMITS.body,
    );
    const keywords = safeCut([pathLabel, headings].filter(Boolean).join(' '), 1_000);

    return {
      type: 'kb_page',
      id: row.id,
      title: safeCut(row.title, SEARCH_SOURCE_LIMITS.title),
      body: plainBody,
      keywords,
      projectId: row.space.projectId,
      spaceId: row.spaceId,
      conversationId: null,
      counterpartyId: null,
      authorId: row.authorId,
      participantIds: [],
      attachmentFileIds,
      chunkMarkdown: row.contentMarkdown,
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

  /** Загружает плоские карты узлов дерева (включая статус) для пачки баз знаний (без N+1). */
  private async loadTreesBySpaceIds(
    spaceIds: readonly string[],
  ): Promise<Map<string, Map<string, KbSearchTreeNode>>> {
    const unique = [...new Set(spaceIds)];
    const result = new Map<string, Map<string, KbSearchTreeNode>>();
    if (unique.length === 0) return result;

    const nodes = await this.prisma.kbPage.findMany({
      where: { spaceId: { in: unique } },
      select: { id: true, spaceId: true, parentId: true, kind: true, title: true, status: true },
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
