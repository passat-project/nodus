import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { buildSubstringSnippet, escapeLike, sanitizePageText } from './file-text.helpers.js';
import { normalizeOcrText } from './file-text.normalize.js';

/** Одна страница текста для записи в `file_text_pages`. */
export interface UpsertFileTextPageInput {
  page: number;
  text: string;
  source: 'native' | 'ocr';
  confidence: number | null;
  ocrStatus: 'pending' | 'ready' | 'failed' | 'skipped';
}

/** Строка результата постраничного чтения `file_text_pages`. */
export interface FileTextPageRow {
  page: number;
  text: string;
  source: string;
  confidence: number | null;
  ocrStatus: string;
}

/** Результат поиска фрагмента внутри одного файла (`GET /files/:id/text/search`). */
export interface FileTextPageSearchHitRow {
  page: number;
  source: string;
  confidence: number | null;
  snippet: string;
}

/** Сводка для обновления `file_text_extracts`. */
export interface SaveFileTextExtractInput {
  fileId: string;
  version: number;
  kind: 'pdf' | 'docx' | 'image';
  pages: { page: number; text: string; source?: 'native' | 'ocr'; confidence?: number | null }[];
  totalPages: number | null;
  chars: number;
  truncated: boolean;
  scannedPages: number[];
  ocrStatus: 'none' | 'pending' | 'partial' | 'ready' | 'failed' | 'skipped';
  contentSha256?: string | null;
  ocrError?: string | null;
}

const SNIPPET_OPTIONS = 'StartSel=«,StopSel=»,MaxWords=28,MinWords=8,MaxFragments=2';

/**
 * Репозиторий постраничного текста вложений (`file_text_pages`) и расширенных
 * операций кэша `file_text_extracts` (#1246).
 * Выделен из `FilesRepository` по инварианту I5 (≤ 300 строк, одна ответственность).
 */
@Injectable()
export class FileTextPagesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает все страницы файла текущей версии в порядке возрастания номера. */
  async findByFileVersion(
    fileId: string,
    version: number,
    tx?: Prisma.TransactionClient,
  ): Promise<FileTextPageRow[]> {
    const db = tx ?? this.prisma;
    return db.fileTextPage.findMany({
      where: { fileId, version },
      orderBy: { page: 'asc' },
      select: { page: true, text: true, source: true, confidence: true, ocrStatus: true },
    });
  }

  /** Считает число строк в `file_text_pages` для текущей версии файла (для ленивой гидратации). */
  async countByFileVersion(fileId: string, version: number): Promise<number> {
    return this.prisma.fileTextPage.count({ where: { fileId, version } });
  }

  /**
   * Берёт пессимистическую блокировку строки `file_objects` внутри транзакции:
   * исключает гонку lost update при `OCR_CONCURRENCY > 1` (#1246).
   */
  async lockFile(fileId: string, tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT id FROM file_objects WHERE id = ${fileId}::uuid FOR UPDATE`,
    );
  }

  /** Возвращает диапазон страниц `[fromPage, toPage]` конкретной версии файла. */
  async findPageRange(
    fileId: string,
    version: number,
    fromPage: number,
    toPage: number,
  ): Promise<FileTextPageRow[]> {
    return this.prisma.fileTextPage.findMany({
      where: { fileId, version, page: { gte: fromPage, lte: toPage } },
      orderBy: { page: 'asc' },
      select: { page: true, text: true, source: true, confidence: true, ocrStatus: true },
    });
  }

  /**
   * Полнотекстовый поиск внутри файла по `file_text_pages`: сначала GIN FTS,
   * затем безопасный `ILIKE` для точных шифров (`72-18П-ПТ`, `16-02/4941`).
   */
  async searchInFile(
    fileId: string,
    version: number,
    query: string,
    limit: number,
  ): Promise<FileTextPageSearchHitRow[]> {
    const ftsRows = await this.prisma.$queryRaw<FileTextPageSearchHitRow[]>(Prisma.sql`
      WITH tsq AS (SELECT websearch_to_tsquery('russian', ${query}) AS q)
      SELECT p.page, p.source, p.confidence,
             ts_headline('russian', p.text, tsq.q, ${SNIPPET_OPTIONS}) AS snippet
      FROM file_text_pages p, tsq
      WHERE p.file_id = ${fileId}::uuid AND p.version = ${version} AND p.ocr_status = 'ready'
        AND to_tsvector('russian', coalesce(p.text, '')) @@ tsq.q
      ORDER BY ts_rank_cd(to_tsvector('russian', coalesce(p.text, '')), tsq.q, 32) DESC, p.page ASC
      LIMIT ${limit}
    `);
    if (ftsRows.length >= limit) return ftsRows;

    const existingPages = new Set(ftsRows.map((row) => row.page));
    const remaining = limit - ftsRows.length;
    const likePattern = `%${escapeLike(query)}%`;
    const fallbackRows = await this.prisma.$queryRaw<
      { page: number; source: string; confidence: number | null; text: string }[]
    >(Prisma.sql`
      SELECT p.page, p.source, p.confidence, p.text
      FROM file_text_pages p
      WHERE p.file_id = ${fileId}::uuid AND p.version = ${version} AND p.ocr_status = 'ready'
        AND p.text ILIKE ${likePattern} ESCAPE '\\'
      ORDER BY p.page ASC
      LIMIT ${limit}
    `);

    for (const row of fallbackRows) {
      if (existingPages.has(row.page)) continue;
      ftsRows.push({
        page: row.page,
        source: row.source,
        confidence: row.confidence,
        snippet: buildSubstringSnippet(row.text, query),
      });
      if (ftsRows.length >= remaining + existingPages.size) break;
    }
    return ftsRows.slice(0, limit);
  }

  /** Идемпотентная запись пачки страниц в `file_text_pages` с чисткой старой версии и C0. */
  async upsertPages(
    fileId: string,
    version: number,
    pages: readonly UpsertFileTextPageInput[],
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (pages.length === 0) return;
    const db = tx ?? this.prisma;
    await db.fileTextPage.deleteMany({ where: { fileId, version: { not: version } } });
    for (const item of pages) {
      const fields = {
        version,
        // Для OCR-страниц дополнительно склеиваем переносы строк и нормализуем омоглифы (#1250).
        text: item.source === 'ocr' ? normalizeOcrText(item.text) : sanitizePageText(item.text),
        source: item.source,
        confidence: item.confidence,
        ocrStatus: item.ocrStatus,
      };
      await db.fileTextPage.upsert({
        where: { fileId_page: { fileId, page: item.page } },
        create: { fileId, page: item.page, ...fields },
        update: fields,
      });
    }
  }

  /** Переводит указанные незавершённые (`pending`) страницы пачки в `failed` (#1246). */
  async markPagesFailed(
    fileId: string,
    version: number,
    pages: readonly number[],
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (pages.length === 0) return;
    const db = tx ?? this.prisma;
    await db.fileTextPage.updateMany({
      where: { fileId, version, page: { in: [...pages] }, ocrStatus: 'pending' },
      data: { ocrStatus: 'failed' },
    });
  }

  /** Сохраняет сводную запись `file_text_extracts` (совместима с `#922` + поля OCR `#1246`). */
  async saveExtractSummary(
    input: SaveFileTextExtractInput,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    const data = {
      version: input.version,
      kind: input.kind,
      pages: input.pages as unknown as Prisma.InputJsonValue,
      totalPages: input.totalPages,
      chars: input.chars,
      truncated: input.truncated,
      scannedPages: input.scannedPages as unknown as Prisma.InputJsonValue,
      ocrStatus: input.ocrStatus,
      ...(input.contentSha256 !== undefined ? { contentSha256: input.contentSha256 } : {}),
      ...(input.ocrError !== undefined ? { ocrError: input.ocrError } : {}),
    };
    await db.fileTextExtract.upsert({
      where: { fileId: input.fileId },
      create: { fileId: input.fileId, ...data },
      update: data,
    });
  }

  /**
   * Удаляет кэш текста (`file_text_extracts`) и все постраничные строки (`file_text_pages`)
   * по списку `fileIds` — вызывается при конфиденциальности или удалении письма (ADR-0050).
   */
  async deleteAllByFileIds(
    fileIds: readonly string[],
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    if (fileIds.length === 0) return 0;
    const db = tx ?? this.prisma;
    const ids = [...fileIds];
    await db.fileTextPage.deleteMany({ where: { fileId: { in: ids } } });
    const res = await db.fileTextExtract.deleteMany({ where: { fileId: { in: ids } } });
    return res.count;
  }

  /**
   * Ищет уже полностью распознанный файл с тем же SHA-256 содержимого
   * для мгновенной контентной дедупликации (одинаковый скан в нескольких письмах).
   */
  async findReadyDuplicateBySha256(
    contentSha256: string,
    excludeFileId: string,
  ): Promise<{
    fileId: string;
    version: number;
    kind: string;
    totalPages: number | null;
    pages: FileTextPageRow[];
  } | null> {
    const extract = await this.prisma.fileTextExtract.findFirst({
      where: {
        contentSha256,
        fileId: { not: excludeFileId },
        ocrStatus: { in: ['ready', 'none'] },
      },
      orderBy: { updatedAt: 'desc' },
      select: { fileId: true, version: true, kind: true, totalPages: true },
    });
    if (!extract) return null;
    const pages = await this.findByFileVersion(extract.fileId, extract.version);
    if (pages.length === 0) return null;
    return { ...extract, pages };
  }

  /**
   * Батчевое чтение первых готовых страниц файлов для подмешивания в `search_documents.body`.
   * Читает только первые 3 страницы каждого файла, чтобы не тащить 100-страничные PDF в память.
   */
  async findExcerptsByFileIds(
    fileIds: readonly string[],
    maxCharsPerFile: number,
  ): Promise<{ fileId: string; excerpt: string }[]> {
    if (fileIds.length === 0) return [];
    const rows = await this.prisma.fileTextPage.findMany({
      where: {
        fileId: { in: [...new Set(fileIds)] },
        ocrStatus: 'ready',
        page: { lte: 3 },
      },
      orderBy: [{ fileId: 'asc' }, { page: 'asc' }],
      select: { fileId: true, text: true },
    });
    const byFile = new Map<string, string[]>();
    for (const row of rows) {
      const clean = row.text.trim();
      if (!clean) continue;
      const list = byFile.get(row.fileId) ?? [];
      list.push(clean);
      byFile.set(row.fileId, list);
    }
    const result: { fileId: string; excerpt: string }[] = [];
    for (const [fileId, parts] of byFile) {
      const joined = parts.join('\n').slice(0, maxCharsPerFile).trim();
      if (joined.length > 0) result.push({ fileId, excerpt: joined });
    }
    return result;
  }

  /** Помечает статус ошибки OCR в `file_text_extracts` (с опциональным фильтром по версии). */
  async markExtractFailed(fileId: string, errorMessage: string, version?: number): Promise<void> {
    await this.prisma.fileTextExtract.updateMany({
      where: { fileId, ...(version !== undefined ? { version } : {}) },
      data: { ocrStatus: 'failed', ocrError: errorMessage.slice(0, 300) },
    });
  }
}
