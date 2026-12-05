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
/** Защитный потолок страниц на один файл при загрузке для чанкинга (согласован с OCR_MAX_PAGES). */
const MAX_READY_PAGES_PER_FILE = 200;

/**
 * Реализация read-порта `FILE_TEXT_READER` (#1246, #1251, ADR-0012):
 * отдаёт другим модулям выжимки первых страниц (`excerpts`) и полные готовые страницы
 * вложений с именами файлов (`readyPages`) батчем без N+1.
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
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return [];

    const [files, extracts, pageRows] = await Promise.all([
      this.prisma.fileObject.findMany({
        where: { id: { in: unique }, deletedAt: null },
        select: { id: true, name: true },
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
        select: { fileId: true, page: true, text: true },
      }),
    ]);

    const nameById = new Map(files.map((f) => [f.id, f.name]));
    const extractById = new Map(extracts.map((e) => [e.fileId, e]));
    const pagesByFile = new Map<string, { page: number; text: string }[]>();

    for (const row of pageRows) {
      if (!nameById.has(row.fileId)) continue;
      const clean = row.text.trim();
      if (!clean) continue;
      const list = pagesByFile.get(row.fileId) ?? [];
      list.push({ page: row.page, text: clean });
      pagesByFile.set(row.fileId, list);
    }

    const result: FileTextReadyFile[] = [];
    for (const fileId of unique) {
      const filePages = pagesByFile.get(fileId);
      if (!filePages || filePages.length === 0) continue;
      const ext = extractById.get(fileId);
      result.push({
        fileId,
        fileName: nameById.get(fileId) ?? 'Документ',
        kind: ext?.kind ?? 'pdf',
        totalPages: ext?.totalPages ?? filePages.length,
        pages: filePages,
      });
    }
    return result;
  }
}
