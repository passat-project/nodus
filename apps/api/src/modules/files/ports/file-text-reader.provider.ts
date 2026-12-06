import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type {
  FileTextExcerpt,
  FileTextReader,
  FileTextReadyFile,
} from '../../../core/ports/file-text-reader.port.js';
import { FileTextPagesRepository } from '../text/file-text-pages.repository.js';

/** Дефолтный лимит символов выжимки одного вложения для `search_documents.body`. */
const DEFAULT_EXCERPT_CHARS = 1_500;
/** Защитный потолок числа вложений, загружаемых для чанкинга одного документа. */
const MAX_READY_FILES = 30;
/** Защитный потолок страниц на один файл при загрузке для чанкинга (согласован с OCR_MAX_PAGES). */
const MAX_READY_PAGES_PER_FILE = 200;
/** Защитные бюджеты символов (предотвращают OOM при аномально длинных PDF/OCR). */
const MAX_CHARS_PER_PAGE = 50_000;
const MAX_CHARS_PER_FILE = 250_000;
const MAX_TOTAL_CHARS = 500_000;

/**
 * Реализация read-порта `FILE_TEXT_READER` (#1246, #1251, ADR-0012):
 * отдаёт другим модулям выжимки первых страниц (`excerpts`) и полные готовые страницы
 * вложений с именами файлов (`readyPages`) батчем без N+1, сверяя `version` и `scanStatus`.
 */
@Injectable()
export class FileTextReaderProvider implements FileTextReader {
  constructor(
    private readonly pages: FileTextPagesRepository,
    private readonly prisma: PrismaService,
  ) {}

  async excerpts(
    fileIds: readonly string[],
    maxCharsPerFile = DEFAULT_EXCERPT_CHARS,
  ): Promise<FileTextExcerpt[]> {
    return this.pages.findExcerptsByFileIds(fileIds, maxCharsPerFile);
  }

  async readyPages(fileIds: readonly string[]): Promise<FileTextReadyFile[]> {
    const unique = [...new Set(fileIds)].slice(0, MAX_READY_FILES);
    if (unique.length === 0) return [];

    const [files, extracts, pageRows] = await Promise.all([
      this.prisma.fileObject.findMany({
        where: { id: { in: unique }, deletedAt: null, scanStatus: { not: 'infected' } },
        select: { id: true, name: true, version: true },
      }),
      this.prisma.fileTextExtract.findMany({
        where: { fileId: { in: unique } },
        select: { fileId: true, kind: true, totalPages: true },
      }),
      this.prisma.fileTextPage.findMany({
        where: {
          fileId: { in: unique },
          ocrStatus: 'ready',
          page: { lte: MAX_READY_PAGES_PER_FILE },
        },
        orderBy: [{ fileId: 'asc' }, { page: 'asc' }],
        select: { fileId: true, version: true, page: true, text: true },
      }),
    ]);

    const fileById = new Map(files.map((f) => [f.id, f]));
    const extractById = new Map(extracts.map((e) => [e.fileId, e]));
    const pagesByFile = new Map<string, { page: number; text: string }[]>();
    const charsByFile = new Map<string, number>();
    let totalChars = 0;

    for (const row of pageRows) {
      if (totalChars >= MAX_TOTAL_CHARS) break;
      const meta = fileById.get(row.fileId);
      // Отбрасываем удалённые, заражённые и страницы устаревших версий файла (после правки ONLYOFFICE).
      if (!meta || (row.version !== undefined && row.version !== meta.version)) continue;
      const clean = row.text.trim();
      if (!clean) continue;

      const fileUsed = charsByFile.get(row.fileId) ?? 0;
      const fileLeft = MAX_CHARS_PER_FILE - fileUsed;
      const totalLeft = MAX_TOTAL_CHARS - totalChars;
      const budget = Math.min(MAX_CHARS_PER_PAGE, fileLeft, totalLeft);
      if (budget <= 0) continue;

      let sliceEnd = budget;
      if (clean.length > sliceEnd && sliceEnd > 0) {
        const last = clean.charCodeAt(sliceEnd - 1);
        if (last >= 0xd800 && last <= 0xdbff) sliceEnd -= 1;
      }
      const bounded = clean.length > sliceEnd ? clean.slice(0, sliceEnd) : clean;
      const list = pagesByFile.get(row.fileId) ?? [];
      list.push({ page: row.page, text: bounded });
      pagesByFile.set(row.fileId, list);
      charsByFile.set(row.fileId, fileUsed + bounded.length);
      totalChars += bounded.length;
    }

    const result: FileTextReadyFile[] = [];
    for (const fileId of unique) {
      const filePages = pagesByFile.get(fileId);
      if (!filePages || filePages.length === 0) continue;
      const meta = fileById.get(fileId);
      const ext = extractById.get(fileId);
      result.push({
        fileId,
        fileName: meta?.name ?? 'Документ',
        kind: ext?.kind ?? 'pdf',
        totalPages: ext?.totalPages ?? filePages.length,
        pages: filePages,
      });
    }
    return result;
  }
}
