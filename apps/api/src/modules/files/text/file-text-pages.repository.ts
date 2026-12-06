import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  buildSubstringSnippet,
  escapeLike,
  groupFileTextExcerpts,
  sanitizePageText,
} from './file-text.helpers.js';
import { normalizeOcrText } from './file-text.normalize.js';
import {
  findExtractMetaInDb,
  markExtractFailedInDb,
  type FileTextExtractMeta,
} from './file-text-persist.helpers.js';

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

/** Состояние заблокированной строки `file_objects` под `FOR UPDATE` для проверки версии и жизненного цикла. */
export interface LockedFileState {
  version: number;
  deletedAt: Date | null;
  scanStatus: string;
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
    return (tx ?? this.prisma).fileTextPage.findMany({
      where: { fileId, version },
      orderBy: { page: 'asc' },
      select: { page: true, text: true, source: true, confidence: true, ocrStatus: true },
    });
  }

  /** Считает число строк в `file_text_pages` для текущей версии файла (для ленивой гидратации). */
  async countByFileVersion(
    fileId: string,
    version: number,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    return (tx ?? this.prisma).fileTextPage.count({ where: { fileId, version } });
  }

  /**
   * Берёт пессимистическую блокировку строки `file_objects` внутри транзакции и возвращает
   * её актуальные `version`, `deletedAt`, `scanStatus` (#1246, #1264): исключает гонку lost update
   * при `OCR_CONCURRENCY > 1` и перезапись новой версии файла устаревшей задачей.
   */
  async lockFile(fileId: string, tx: Prisma.TransactionClient): Promise<LockedFileState | null> {
    const [row] = await tx.$queryRaw<
      { version: number; deleted_at: Date | null; scan_status: string }[]
    >(
      Prisma.sql`SELECT version, deleted_at, scan_status FROM file_objects WHERE id = ${fileId}::uuid FOR UPDATE`,
    );
    return row
      ? { version: row.version, deletedAt: row.deleted_at, scanStatus: row.scan_status }
      : null;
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

  /** Идемпотентная батчевая запись пачки страниц в `file_text_pages` с чисткой старой версии и C0 (#1264). */
  async upsertPages(
    fileId: string,
    version: number,
    pages: readonly UpsertFileTextPageInput[],
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (pages.length === 0) return;
    // Дедуплицируем по номеру страницы (last-wins), чтобы единый INSERT ... ON CONFLICT DO UPDATE
    // не падал с PostgreSQL ERROR 21000 при дублях в ответе OCR или JSONB (#1264).
    const deduped = [...new Map(pages.map((item) => [item.page, item])).values()];
    const db = tx ?? this.prisma;
    await db.fileTextPage.deleteMany({ where: { fileId, version: { not: version } } });
    const pageNums = deduped.map((item) => item.page);
    const texts = deduped.map((item) =>
      // Для OCR-страниц дополнительно склеиваем переносы строк и нормализуем омоглифы (#1250).
      item.source === 'ocr' ? normalizeOcrText(item.text) : sanitizePageText(item.text),
    );
    const sources = deduped.map((item) => item.source);
    const confidences = deduped.map((item) => item.confidence);
    const statuses = deduped.map((item) => item.ocrStatus);
    await db.$executeRaw(Prisma.sql`
      INSERT INTO file_text_pages (id, file_id, version, page, text, source, confidence, ocr_status, created_at, updated_at)
      SELECT gen_random_uuid(), ${fileId}::uuid, ${version},
             u.page, u.text, u.source, u.confidence, u.ocr_status, now(), now()
      FROM unnest(
        ${pageNums}::int[],
        ${texts}::text[],
        ${sources}::text[],
        ${confidences}::double precision[],
        ${statuses}::text[]
      ) AS u(page, text, source, confidence, ocr_status)
      ON CONFLICT (file_id, page) DO UPDATE SET
        version = EXCLUDED.version,
        text = EXCLUDED.text,
        source = EXCLUDED.source,
        confidence = EXCLUDED.confidence,
        ocr_status = EXCLUDED.ocr_status,
        updated_at = now()
    `);
  }

  /** Переводит указанные незавершённые (`pending`) страницы пачки в `failed` (#1246). */
  async markPagesFailed(
    fileId: string,
    version: number,
    pages: readonly number[],
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (pages.length === 0) return;
    await (tx ?? this.prisma).fileTextPage.updateMany({
      where: { fileId, version, page: { in: [...pages] }, ocrStatus: 'pending' },
      data: { ocrStatus: 'failed' },
    });
  }

  /** Сохраняет сводную запись `file_text_extracts` (совместима с `#922` + поля OCR `#1246`). */
  async saveExtractSummary(
    input: SaveFileTextExtractInput,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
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
    await (tx ?? this.prisma).fileTextExtract.upsert({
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
    const ids = [...new Set(fileIds)];
    const run = async (db: Prisma.TransactionClient | PrismaService): Promise<number> => {
      if (!tx && typeof db.$queryRaw === 'function') {
        await db.$queryRaw(Prisma.sql`
          SELECT id FROM file_objects WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE
        `);
      }
      await db.fileTextPage.deleteMany({ where: { fileId: { in: ids } } });
      return (await db.fileTextExtract.deleteMany({ where: { fileId: { in: ids } } })).count;
    };
    if (tx) return run(tx);
    if (typeof this.prisma.$transaction === 'function') {
      return this.prisma.$transaction((innerTx) => run(innerTx));
    }
    return run(this.prisma);
  }

  /**
   * Ищет уже полностью распознанный живой незаражённый файл с тем же SHA-256 содержимого
   * для мгновенной контентной дедупликации (одинаковый скан в нескольких письмах, #1264).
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
        file: { deletedAt: null, scanStatus: { not: 'infected' } },
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        fileId: true,
        version: true,
        kind: true,
        totalPages: true,
        file: { select: { version: true } },
      },
    });
    if (!extract || extract.version !== extract.file.version) return null;
    const pages = await this.findByFileVersion(extract.fileId, extract.version);
    if (pages.length === 0) return null;
    const { fileId, version, kind, totalPages } = extract;
    return { fileId, version, kind, totalPages, pages };
  }

  /**
   * Батчевое чтение первых готовых страниц актуальных незаражённых файлов для `search_documents.body`.
   * Читает только первые 3 страницы каждого файла, фильтруя `deleted_at`/`scan_status`/`version` (#1264).
   */
  async findExcerptsByFileIds(
    fileIds: readonly string[],
    maxCharsPerFile: number,
  ): Promise<{ fileId: string; excerpt: string }[]> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return [];
    const rows = await this.prisma.$queryRaw<{ file_id: string; text: string }[]>(Prisma.sql`
      SELECT p.file_id, p.text
      FROM file_text_pages p
      JOIN file_objects fo ON fo.id = p.file_id
        AND fo.version = p.version AND fo.deleted_at IS NULL AND fo.scan_status <> 'infected'
      WHERE p.file_id = ANY(${unique}::uuid[]) AND p.ocr_status = 'ready' AND p.page <= 3
      ORDER BY p.file_id ASC, p.page ASC
    `);
    return groupFileTextExcerpts(rows, maxCharsPerFile);
  }

  /** Возвращает сохранённое `totalPages` из `file_text_extracts` для текущей версии (#1264). */
  findExtractTotalPages(fileId: string, version: number, tx?: Prisma.TransactionClient) {
    return findExtractMetaInDb(tx ?? this.prisma, fileId, version).then(
      (meta) => meta?.totalPages ?? null,
    );
  }

  /** Возвращает `kind`, `totalPages` и `contentSha256` из `file_text_extracts` для текущей версии. */
  findExtractMeta(
    fileId: string,
    version: number,
    tx?: Prisma.TransactionClient,
  ): Promise<FileTextExtractMeta | null> {
    return findExtractMetaInDb(tx ?? this.prisma, fileId, version);
  }

  /**
   * Фиксирует ошибку OCR в `file_text_extracts` через upsert в переданной транзакции `tx` (#1264):
   * использует реальный `kind` файла и сбрасывает устаревшие поля при смене версии ONLYOFFICE.
   */
  markExtractFailed(
    fileId: string,
    errorMessage: string,
    version?: number,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    return markExtractFailedInDb(tx ?? this.prisma, fileId, errorMessage, version);
  }
}
