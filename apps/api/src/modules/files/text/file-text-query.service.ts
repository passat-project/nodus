import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type FileTextKind,
  type FileTextOcrStatus,
  type FileTextResponse,
  type FileTextSearchResponse,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  FilesRepository,
  type FileObjectRow,
  type FileTextExtractRow,
} from '../files.repository.js';
import { OfficeSessionService } from '../office/office-session.service.js';
import {
  FileTextPagesRepository,
  type UpsertFileTextPageInput,
} from './file-text-pages.repository.js';
import { FileTextService } from './file-text.service.js';

/**
 * Постраничный поиск и чтение диапазона страниц внутри одного вложения (#1246).
 *
 * Выделен из `FileTextService` (I5 ≤ 300 строк): обслуживает инструменты ИИ-агента
 * `files.search_in_file` и `files.read_pages` для работы с объёмными 100-страничными PDF
 * без перегрузки контекста. Строго соблюдает те же права доступа и вето приватности
 * конфиденциальных писем (ADR-0050: чужой файл → 404, конфиденциальный → 403, заражённый → 410).
 */
@Injectable()
export class FileTextQueryService {
  constructor(
    private readonly repo: FilesRepository,
    private readonly pagesRepo: FileTextPagesRepository,
    private readonly office: OfficeSessionService,
    private readonly fileText: FileTextService,
  ) {}

  /** Полнотекстовый поиск фрагментов по страницам конкретного файла. */
  async searchInFile(
    fileId: string,
    userId: string,
    query: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<FileTextSearchResponse> {
    const file = await this.assertReadable(fileId, userId);
    const extract = await this.ensurePagesReady(file, userId, signal);
    const hits = await this.pagesRepo.searchInFile(file.id, file.version, query, limit);
    return {
      fileId: file.id,
      name: file.name,
      query,
      totalPages: extract?.totalPages ?? null,
      ocrStatus: normalizeOcrStatus(extract?.ocrStatus),
      hits: hits.map((hit) => ({
        page: hit.page,
        source: hit.source === 'ocr' ? 'ocr' : 'native',
        confidence: hit.confidence,
        snippet: hit.snippet,
      })),
    };
  }

  /** Чтение конкретного диапазона страниц `[fromPage, toPage]` (до 20 страниц за вызов). */
  async readPages(
    fileId: string,
    userId: string,
    fromPage: number,
    toPage: number,
    signal?: AbortSignal,
  ): Promise<FileTextResponse> {
    const file = await this.assertReadable(fileId, userId);
    const extract = await this.ensurePagesReady(file, userId, signal);
    const rows = await this.pagesRepo.findPageRange(file.id, file.version, fromPage, toPage);
    const pages = rows
      .filter((row) => row.ocrStatus === 'ready')
      .map((row) => ({
        page: row.page,
        text: row.text,
        source: (row.source === 'ocr' ? 'ocr' : 'native') as 'native' | 'ocr',
        ...(row.confidence !== null ? { confidence: row.confidence } : {}),
      }));
    const scannedPages = rows
      .filter((row) => row.ocrStatus !== 'ready' || row.text.trim().length === 0)
      .map((row) => row.page);
    const chars = pages.reduce((sum, p) => sum + p.text.length, 0);
    return {
      fileId: file.id,
      name: file.name,
      kind: normalizeKind(extract?.kind),
      totalPages: extract?.totalPages ?? null,
      pagesRead: pages.length,
      pages,
      chars,
      truncated: false,
      scannedPages,
      ocrStatus: normalizeOcrStatus(extract?.ocrStatus),
    };
  }

  /**
   * Гарантирует наличие актуальных строк в `file_text_pages`:
   * если кэш `file_text_extracts` создан до выкатки `#1246` (миграция без переноса JSONB),
   * лениво гидратирует `file_text_pages` из `extract.pages` без повторного парсинга PDF.
   */
  private async ensurePagesReady(
    file: FileObjectRow,
    userId: string,
    signal?: AbortSignal,
  ): Promise<FileTextExtractRow | null> {
    let extract = await this.repo.findTextExtract(file.id);
    if (!extract || extract.version !== file.version) {
      await this.fileText.extract(file.id, userId, signal);
      extract = await this.repo.findTextExtract(file.id);
    }
    if (!extract || !Array.isArray(extract.pages) || extract.pages.length === 0) return extract;
    const count = await this.pagesRepo.countByFileVersion(file.id, file.version);
    if (count > 0) return extract;

    const scanned = new Set(
      Array.isArray(extract.scannedPages)
        ? extract.scannedPages.filter((n): n is number => typeof n === 'number')
        : [],
    );
    const hydrated: UpsertFileTextPageInput[] = [];
    for (const raw of extract.pages) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as {
        page?: unknown;
        text?: unknown;
        source?: unknown;
        confidence?: unknown;
      };
      if (typeof entry.page !== 'number' || typeof entry.text !== 'string') continue;
      hydrated.push({
        page: entry.page,
        text: entry.text,
        source: entry.source === 'ocr' ? 'ocr' : 'native',
        confidence: typeof entry.confidence === 'number' ? entry.confidence : null,
        ocrStatus: scanned.has(entry.page) && entry.text.trim().length === 0 ? 'skipped' : 'ready',
      });
    }
    if (hydrated.length > 0) {
      await this.pagesRepo.upsertPages(file.id, file.version, hydrated);
    }
    return extract;
  }

  /** Проверяет доступ к файлу, вето конфиденциальности (403) и антивирусный карантин (410). */
  private async assertReadable(fileId: string, userId: string): Promise<FileObjectRow> {
    const { file, textDenied } = await this.office.resolveAccess(fileId, userId);
    if (textDenied) {
      throw new DomainException(
        ErrorCode.FILE_TEXT_FORBIDDEN,
        'Text of confidential attachment is not available to AI',
        undefined,
        403,
      );
    }
    if (file.scanStatus === 'infected') {
      throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
    }
    return file;
  }
}

function normalizeKind(raw: string | undefined): FileTextKind {
  if (raw === 'docx' || raw === 'image') return raw;
  return 'pdf';
}

function normalizeOcrStatus(raw: string | undefined): FileTextOcrStatus {
  if (
    raw === 'pending' ||
    raw === 'partial' ||
    raw === 'ready' ||
    raw === 'failed' ||
    raw === 'skipped'
  ) {
    return raw;
  }
  return 'none';
}
