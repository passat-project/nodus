import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type FileTextKind,
  type FileTextOcrStatus,
  type FileTextResponse,
  type FileTextSearchResponse,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import { runWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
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
    private readonly txRunner: TransactionRunner,
    private readonly fileAccess: FileAccessRegistry,
  ) {}

  /** Полнотекстовый поиск фрагментов по страницам конкретного файла с автосменой раскладки (#1807). */
  async searchInFile(
    fileId: string,
    userId: string,
    query: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<FileTextSearchResponse> {
    const file = await this.assertReadable(fileId, userId);
    const extract = await this.ensurePagesReady(file, userId, signal);
    const hits = signal?.aborted
      ? []
      : (
          await runWithLayoutFallback(
            query,
            (q) => this.pagesRepo.searchInFile(file.id, file.version, q, limit),
            (rows) => rows.length === 0,
            signal,
          )
        ).result;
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
   * - переизвлекает текст, если кэша нет, устарела версия или остался пустой `failed`-стаб;
   * - для старого кэша `#922` (до миграции `file_text_pages`) лениво гидратирует страницы
   *   внутри транзакции под `lockFile` с перепроверкой приватности ADR-0050.
   */
  private async ensurePagesReady(
    file: FileObjectRow,
    userId: string,
    signal?: AbortSignal,
  ): Promise<FileTextExtractRow | null> {
    let extract = await this.repo.findTextExtract(file.id);
    const isEmptyFailedStub =
      extract?.ocrStatus === 'failed' && Array.isArray(extract.pages) && extract.pages.length === 0;
    if (!extract || extract.version !== file.version || isEmptyFailedStub) {
      await this.fileText.extract(file.id, userId, signal);
      extract = await this.repo.findTextExtract(file.id);
    }
    if (!extract || extract.version !== file.version) return extract;
    if (!Array.isArray(extract.pages) || extract.pages.length === 0) return extract;
    const count = await this.pagesRepo.countByFileVersion(file.id, file.version);
    if (count > 0) return extract;

    return this.hydratePagesTx(file);
  }

  /**
   * Атомарная ленивая гидратация `file_text_pages` под `FOR UPDATE` на `file_objects`:
   * исключает гонку с переключением письма в конфиденциальное, удалением, карантином или сменой версии.
   */
  private async hydratePagesTx(file: FileObjectRow): Promise<FileTextExtractRow | null> {
    let freshExtract: FileTextExtractRow | null = null;
    let denied = false;
    await this.txRunner.run(async (tx) => {
      const locked = await this.pagesRepo.lockFile(file.id, tx);
      if (!locked) return;
      if (locked.deletedAt !== null || locked.scanStatus === 'infected') {
        await this.pagesRepo.deleteAllByFileIds([file.id], tx);
        return;
      }
      if (locked.version !== file.version) return;
      if (await this.fileAccess.isTextDenied(file.id, tx)) {
        await this.pagesRepo.deleteAllByFileIds([file.id], tx);
        denied = true;
        return;
      }
      const extract = await this.repo.findTextExtract(file.id, tx);
      freshExtract = extract;
      if (!extract || extract.version !== file.version) return;
      if (!Array.isArray(extract.pages) || extract.pages.length === 0) return;
      const count = await this.pagesRepo.countByFileVersion(file.id, file.version, tx);
      if (count > 0) return;

      const hydrated = buildHydratedPages(extract);
      if (hydrated.length > 0) {
        await this.pagesRepo.upsertPages(file.id, file.version, hydrated, tx);
      }
    });
    if (denied) throw this.forbiddenError();
    return freshExtract;
  }

  /** Проверяет доступ к файлу, вето конфиденциальности (403) и антивирусный карантин (410). */
  private async assertReadable(fileId: string, userId: string): Promise<FileObjectRow> {
    const { file, textDenied } = await this.office.resolveAccess(fileId, userId);
    if (textDenied) throw this.forbiddenError();
    if (file.derivedFrom != null) {
      throw new DomainException(
        ErrorCode.FILE_TEXT_UNSUPPORTED,
        'Derived files do not support text extraction',
        undefined,
        415,
      );
    }
    if (file.scanStatus === 'infected') {
      throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
    }
    return file;
  }

  /** Единая ошибка 403 при отказе в чтении текста конфиденциального письма (ADR-0050). */
  private forbiddenError(): DomainException {
    return new DomainException(
      ErrorCode.FILE_TEXT_FORBIDDEN,
      'Text of confidential attachment is not available to AI',
      undefined,
      403,
    );
  }
}

/** Собирает нормализованные записи страниц `file_text_pages` из JSONB `file_text_extracts`. */
function buildHydratedPages(extract: FileTextExtractRow): UpsertFileTextPageInput[] {
  if (!Array.isArray(extract.pages)) return [];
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
  return hydrated;
}

/** Нормализует тип вложения к перечислению контракта `FileTextKind`. */
function normalizeKind(raw: string | undefined): FileTextKind {
  if (raw === 'docx' || raw === 'image') return raw;
  return 'pdf';
}

/** Нормализует статус фонового OCR к перечислению контракта `FileTextOcrStatus`. */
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
