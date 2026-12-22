import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import { FileAccessRegistry } from '../../core/ports/file-access.registry.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../core/ports/file-object-reader.port.js';
import { FILE_TEXT_READER, type FileTextReader } from '../../core/ports/file-text-reader.port.js';
import type {
  SearchScanCursor,
  SearchScanPage,
  SearchSourceDocument,
  SearchSourceProvider,
} from '../../core/ports/search-source.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import {
  effectiveKbUpdatedAt,
  hasOnlyPublishedAncestors,
  isSecretProjectKbRow,
  searchPageSelect,
  toKbSearchRow,
  type KbSearchTreeNode,
  type SearchPageRow,
} from './kb-search-source.helpers.js';

/** Потолок знаков выдержки вложения статьи БЗ в `search_documents.body`. */
const KB_ATTACHMENT_EXCERPT_CHARS = 1_500;
/** Размер пачки потокового обхода статей БЗ по базе или проекту (W11-08, #1709). */
const KB_STREAM_BATCH_SIZE = 200;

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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly fileAccess?: FileAccessRegistry,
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
    const secretProjectIds = await this.resolveSecretProjectIds(activeRows);
    const [trees, attachmentsMeta] = await Promise.all([
      this.loadTreesBySpaceIds(activeRows.map((row) => row.spaceId)),
      this.loadAttachmentsMeta(activeRows, secretProjectIds),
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
          sourceUpdatedAt: row ? effectiveKbUpdatedAt(row, tree) : new Date(),
        });
        continue;
      }
      docs.push(toKbSearchRow(row, tree, attachmentsMeta, secretProjectIds));
    }
    return docs;
  }

  /** Полный проход по статьям БЗ (`kind = 'page'`) для `pnpm search:reindex`. */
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
    const docs: SearchSourceDocument[] = [];
    await this.forEachBySpace(spaceId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

  /** Потоково обходит статьи базы знаний `spaceId` пачками по 200 без загрузки всех документов в RAM (W11-08, #1709). */
  async forEachBySpace(
    spaceId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    await this.forEachPagesWhere({ spaceId, kind: 'page' }, onBatch);
  }

  /** Возвращает документы всех статей проектных БЗ указанного проекта (W11-01, #1709). */
  async loadByProject(projectId: string): Promise<SearchSourceDocument[]> {
    const docs: SearchSourceDocument[] = [];
    await this.forEachByProject(projectId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

  /** Потоково обходит статьи всех проектных БЗ проекта `projectId` пачками по 200 (W11-01/W11-08, #1709). */
  async forEachByProject(
    projectId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    await this.forEachPagesWhere({ kind: 'page', space: { projectId } }, onBatch);
  }

  /** Курсорный обход статей БЗ по `id ASC` с кэшированием деревьев пространств на проход (#1709). */
  private async forEachPagesWhere(
    where: Record<string, unknown>,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    const treeCache = new Map<string, Map<string, KbSearchTreeNode>>();
    let afterId: string | null = null;
    for (;;) {
      const rows: SearchPageRow[] = await this.prisma.kbPage.findMany({
        where: afterId ? { ...where, id: { gt: afterId } } : where,
        select: searchPageSelect,
        orderBy: { id: 'asc' },
        take: KB_STREAM_BATCH_SIZE,
      });
      if (rows.length === 0) break;
      await onBatch(await this.buildDocuments(rows, treeCache));
      if (rows.length < KB_STREAM_BATCH_SIZE) break;
      afterId = rows[rows.length - 1]!.id;
    }
  }

  /** Батчевая сборка поисковых строк и tombstones для списка загруженных страниц БЗ. */
  private async buildDocuments(
    rows: readonly SearchPageRow[],
    treeCache?: Map<string, Map<string, KbSearchTreeNode>>,
  ): Promise<SearchSourceDocument[]> {
    const activeRows = rows.filter((row) => this.isIndexable(row));
    const secretProjectIds = await this.resolveSecretProjectIds(activeRows);
    const [trees, attachmentsMeta] = await Promise.all([
      this.loadTreesBySpaceIds(
        activeRows.map((row) => row.spaceId),
        treeCache,
      ),
      this.loadAttachmentsMeta(activeRows, secretProjectIds),
    ]);
    return rows.map((row): SearchSourceDocument => {
      const tree = trees.get(row.spaceId);
      if (!this.isIndexable(row) || !hasOnlyPublishedAncestors(row.id, tree)) {
        return {
          type: 'kb_page',
          id: row.id,
          deleted: true,
          sourceUpdatedAt: effectiveKbUpdatedAt(row, tree),
        };
      }
      return toKbSearchRow(row, tree, attachmentsMeta, secretProjectIds);
    });
  }

  /** Определяет секретные/недоступные проекты среди проектных БЗ (fail-closed, ADR-0050, #1709). */
  private async resolveSecretProjectIds(rows: readonly SearchPageRow[]): Promise<Set<string>> {
    const projectIds = [
      ...new Set(
        rows
          .filter((row) => row.space.kind === 'project' || row.space.projectId !== null)
          .map((row) => row.space.projectId)
          .filter((id): id is string => id !== null),
      ),
    ];
    if (projectIds.length === 0) return new Set();
    if (!this.projects) return new Set(projectIds);
    const states = await this.projects.knowledgeStates(projectIds);
    const secret = new Set<string>();
    for (const id of projectIds) {
      const state = states.get(id);
      if (!state || state.visibility === 'secret' || state.status === 'archived') secret.add(id);
    }
    return secret;
  }

  /** Батчево загружает имена и текстовые выдержки живых незапрещённых вложений через порты (I3/I6, ADR-0050). */
  private async loadAttachmentsMeta(
    rows: readonly SearchPageRow[],
    secretProjectIds: ReadonlySet<string>,
  ): Promise<{
    names: ReadonlyMap<string, string>;
    excerpts: ReadonlyMap<string, string>;
    allowedAttachmentIds: ReadonlySet<string>;
  }> {
    const allFileIds = [
      ...new Set(rows.flatMap((row) => (row.files ?? []).map((entry) => entry.fileId))),
    ];
    if (allFileIds.length === 0) {
      return { names: new Map(), excerpts: new Map(), allowedAttachmentIds: new Set() };
    }
    const openRows = rows.filter((row) => !isSecretProjectKbRow(row, secretProjectIds));
    const candidateOcrIds = [
      ...new Set(openRows.flatMap((row) => (row.files ?? []).map((entry) => entry.fileId))),
    ];
    const [refs, deniedIds] = await Promise.all([
      this.files ? this.files.refs(allFileIds) : Promise.resolve([]),
      candidateOcrIds.length > 0 && this.fileAccess
        ? this.fileAccess.filterTextDenied(candidateOcrIds)
        : Promise.resolve(new Set<string>()),
    ]);
    const liveCleanIds = this.files
      ? new Set(refs.filter((file) => file.scanStatus !== 'infected').map((file) => file.id))
      : null;
    const allowedAttachmentIds = new Set(
      candidateOcrIds.filter(
        (id) => !deniedIds.has(id) && (liveCleanIds === null || liveCleanIds.has(id)),
      ),
    );
    const allowedList = [...allowedAttachmentIds];
    const excerptRows =
      this.fileTexts && allowedList.length > 0
        ? await this.fileTexts.excerpts(allowedList, KB_ATTACHMENT_EXCERPT_CHARS)
        : [];
    return {
      names: new Map(refs.map((file) => [file.id, file.name])),
      excerpts: new Map(excerptRows.map((entry) => [entry.fileId, entry.excerpt])),
      allowedAttachmentIds,
    };
  }

  /** Определяет, должна ли страница попадать в индекс единого поиска. */
  private isIndexable(row: SearchPageRow): boolean {
    return row.kind === 'page' && row.status === 'published' && row.space.archivedAt === null;
  }

  /** Загружает плоские карты узлов дерева (статус и `updatedAt`) для пачки БЗ с опциональным кэшем. */
  private async loadTreesBySpaceIds(
    spaceIds: readonly string[],
    cache?: Map<string, Map<string, KbSearchTreeNode>>,
  ): Promise<Map<string, Map<string, KbSearchTreeNode>>> {
    const unique = [...new Set(spaceIds)];
    const result = new Map<string, Map<string, KbSearchTreeNode>>();
    const toFetch: string[] = [];
    for (const id of unique) {
      const hit = cache?.get(id);
      if (hit) result.set(id, hit);
      else toFetch.push(id);
    }
    if (toFetch.length === 0) return result;

    const nodes = await this.prisma.kbPage.findMany({
      where: { spaceId: { in: toFetch } },
      select: {
        id: true,
        spaceId: true,
        parentId: true,
        kind: true,
        title: true,
        status: true,
        updatedAt: true,
      },
    });
    for (const id of toFetch) {
      const empty = new Map<string, KbSearchTreeNode>();
      result.set(id, empty);
      cache?.set(id, empty);
    }
    for (const node of nodes) {
      const byId = result.get(node.spaceId)!;
      byId.set(node.id, node);
    }
    return result;
  }
}
