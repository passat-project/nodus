import type { FileTextOcrStatus, FileTextResponse } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { FileObjectRow, FilesRepository } from '../files.repository.js';
import type { extractAttachmentText } from './file-text.extractors.js';
import { detectOcrFileKind } from './file-text.triage.js';
import type {
  FileTextPageRow,
  FileTextPagesRepository,
  UpsertFileTextPageInput,
} from './file-text-pages.repository.js';

/** Готовый кандидат-донор OCR по совпадению SHA-256 и типа `kind` (#1264, #1504). */
export interface ReadyOcrDuplicate {
  fileId: string;
  version: number;
  kind: string;
  totalPages: number | null;
  pages: FileTextPageRow[];
}

/** Выбирает до `limit` готовых OCR-кандидатов по `contentSha256` и `kind` (без фильтра `isTextDenied`). */
export async function findReadyDuplicatesInDb(
  db: Pick<Prisma.TransactionClient, 'fileTextExtract'>,
  loadPages: (fileId: string, version: number) => Promise<FileTextPageRow[]>,
  contentSha256: string,
  excludeFileId: string,
  kind?: string,
  limit = 5,
): Promise<ReadyOcrDuplicate[]> {
  const extracts = await db.fileTextExtract.findMany({
    where: {
      contentSha256,
      fileId: { not: excludeFileId },
      ...(kind ? { kind } : {}),
      ocrStatus: { in: ['ready', 'none'] },
      file: { deletedAt: null, scanStatus: { not: 'infected' } },
    },
    orderBy: { updatedAt: 'desc' },
    take: limit,
    select: {
      fileId: true,
      version: true,
      kind: true,
      totalPages: true,
      file: { select: { version: true } },
    },
  });
  const results: ReadyOcrDuplicate[] = [];
  for (const extract of extracts) {
    if (extract.version !== extract.file.version) continue;
    const pages = await loadPages(extract.fileId, extract.version);
    if (pages.length === 0) continue;
    results.push({
      fileId: extract.fileId,
      version: extract.version,
      kind: extract.kind,
      totalPages: extract.totalPages,
      pages,
    });
  }
  return results;
}

/** Метаданные сводной записи `file_text_extracts` для текущей версии файла. */
export interface FileTextExtractMeta {
  kind: 'pdf' | 'docx' | 'image';
  totalPages: number | null;
  contentSha256: string | null;
}

/** Возвращает `kind`, `totalPages` и `contentSha256` сводки `file_text_extracts` для указанной версии. */
export async function findExtractMetaInDb(
  db: Pick<Prisma.TransactionClient, 'fileTextExtract'>,
  fileId: string,
  version: number,
): Promise<FileTextExtractMeta | null> {
  const row = await db.fileTextExtract.findUnique({
    where: { fileId },
    select: { version: true, kind: true, totalPages: true, contentSha256: true },
  });
  if (!row || row.version !== version) return null;
  const kind = row.kind === 'docx' || row.kind === 'image' ? row.kind : 'pdf';
  return { kind, totalPages: row.totalPages, contentSha256: row.contentSha256 };
}

/**
 * Фиксирует ошибку OCR в `file_text_extracts` через upsert в переданном `db`/`tx` (#1264):
 * определяет реальный `kind` файла и сбрасывает поля прошлой версии при обновлении ONLYOFFICE.
 */
export async function markExtractFailedInDb(
  db: Pick<Prisma.TransactionClient, 'fileTextExtract' | 'fileObject'>,
  fileId: string,
  errorMessage: string,
  version?: number,
): Promise<void> {
  const trimmed = errorMessage.slice(0, 300);
  const updated = await db.fileTextExtract.updateMany({
    where: { fileId, ...(version !== undefined ? { version } : {}) },
    data: { ocrStatus: 'failed', ocrError: trimmed },
  });
  if (updated.count > 0) return;
  const file = await db.fileObject.findUnique({
    where: { id: fileId },
    select: { version: true, name: true, mime: true, deletedAt: true },
  });
  if (!file || file.deletedAt !== null) return;
  if (version !== undefined && file.version !== version) return;
  const kind = detectOcrFileKind(file.name ?? '', file.mime ?? '') ?? 'pdf';
  const resetData = {
    version: file.version,
    kind,
    pages: [],
    totalPages: null,
    chars: 0,
    truncated: false,
    scannedPages: [],
    ocrStatus: 'failed',
    ocrError: trimmed,
  };
  await db.fileTextExtract.upsert({
    where: { fileId },
    create: { fileId, ...resetData },
    update: resetData,
  });
}

/**
 * Результат проверки заблокированной строки `file_objects` внутри транзакции:
 * - `'ok'` — можно писать;
 * - `'skip'` — файл отсутствует, сменил версию, удалён или заражён (при удалении/карантине кэш уже очищен);
 * - `'denied'` — вето приватности ADR-0050 (кэш очищен в `tx`, ошибку бросаем после коммита `tx`).
 */
type LockedFileVerdict = 'ok' | 'skip' | 'denied';

/**
 * Берёт `FOR UPDATE` на `file_objects` и сверяет версию, статус удаления/карантина и приватность ADR-0050.
 */
async function checkLockedFileForPersist(
  deps: {
    pagesRepo: FileTextPagesRepository;
    accessRegistry?: FileAccessRegistry;
  },
  file: Pick<FileObjectRow, 'id' | 'version'>,
  tx: Prisma.TransactionClient,
): Promise<LockedFileVerdict> {
  const locked = await deps.pagesRepo.lockFile(file.id, tx);
  if (!locked) return 'skip';
  if (locked.deletedAt !== null || locked.scanStatus === 'infected') {
    await deps.pagesRepo.deleteAllByFileIds([file.id], tx);
    return 'skip';
  }
  if (locked.version !== file.version) return 'skip';
  if (deps.accessRegistry && (await deps.accessRegistry.isTextDenied(file.id, tx))) {
    await deps.pagesRepo.deleteAllByFileIds([file.id], tx);
    return 'denied';
  }
  return 'ok';
}

/**
 * Сохраняет нативный текст PDF/DOCX под `lockFile` с проверкой версии, статуса и приватности ADR-0050 (#1264),
 * не затирая уже готовые или выполняющиеся фоновые OCR-страницы текущей версии.
 */
export async function persistNativeTextExtract(
  deps: {
    repo: FilesRepository;
    pagesRepo?: FileTextPagesRepository;
    txRunner?: TransactionRunner;
    accessRegistry?: FileAccessRegistry;
    onDenied: () => Error;
  },
  file: FileObjectRow,
  extracted: Awaited<ReturnType<typeof extractAttachmentText>>,
  nativePages: readonly UpsertFileTextPageInput[],
): Promise<void> {
  if (deps.pagesRepo && deps.txRunner) {
    let denied = false;
    await deps.txRunner.run(async (tx) => {
      const verdict = await checkLockedFileForPersist(
        { pagesRepo: deps.pagesRepo!, accessRegistry: deps.accessRegistry },
        file,
        tx,
      );
      if (verdict === 'denied') {
        denied = true;
        return;
      }
      if (verdict === 'skip') return;
      const existingPages = await deps.pagesRepo!.findByFileVersion(file.id, file.version, tx);
      const hasBackgroundOcr = existingPages.some(
        (p) => p.source === 'ocr' && (p.ocrStatus === 'ready' || p.ocrStatus === 'pending'),
      );
      if (hasBackgroundOcr) return;
      await deps.pagesRepo!.upsertPages(file.id, file.version, nativePages, tx);
      await deps.pagesRepo!.saveExtractSummary(
        {
          fileId: file.id,
          version: file.version,
          kind: extracted.kind,
          pages: extracted.pages,
          totalPages: extracted.totalPages,
          chars: extracted.chars,
          truncated: extracted.truncated,
          scannedPages: extracted.scannedPages,
          ocrStatus: 'none',
        },
        tx,
      );
    });
    if (denied) throw deps.onDenied();
    return;
  }
  await deps.repo.saveTextExtract({
    fileId: file.id,
    version: file.version,
    kind: extracted.kind,
    pages: extracted.pages,
    totalPages: extracted.totalPages,
    chars: extracted.chars,
    truncated: extracted.truncated,
    scannedPages: extracted.scannedPages,
  });
  if (deps.pagesRepo) {
    await deps.pagesRepo.upsertPages(file.id, file.version, nativePages);
  }
}

/**
 * Сохраняет on-demand OCR-текст изображения под `lockFile` с проверкой версии, статуса и приватности ADR-0050 (#1264).
 */
export async function persistImageTextExtract(
  deps: {
    pagesRepo?: FileTextPagesRepository;
    txRunner?: TransactionRunner;
    accessRegistry?: FileAccessRegistry;
    onDenied: () => Error;
  },
  file: FileObjectRow,
  data: {
    response: FileTextResponse;
    pageInputs: readonly UpsertFileTextPageInput[];
    ocrStatus: FileTextOcrStatus;
  },
): Promise<void> {
  if (!deps.pagesRepo) return;
  const summary = {
    fileId: file.id,
    version: file.version,
    kind: 'image' as const,
    pages: data.response.pages,
    totalPages: data.response.totalPages,
    chars: data.response.chars,
    truncated: data.response.truncated,
    scannedPages: data.response.scannedPages,
    ocrStatus: data.ocrStatus,
  };
  if (deps.txRunner) {
    let denied = false;
    await deps.txRunner.run(async (tx) => {
      const verdict = await checkLockedFileForPersist(
        { pagesRepo: deps.pagesRepo!, accessRegistry: deps.accessRegistry },
        file,
        tx,
      );
      if (verdict === 'denied') {
        denied = true;
        return;
      }
      if (verdict === 'skip') return;
      await deps.pagesRepo!.upsertPages(file.id, file.version, data.pageInputs, tx);
      await deps.pagesRepo!.saveExtractSummary(summary, tx);
    });
    if (denied) throw deps.onDenied();
    return;
  }
  await deps.pagesRepo.upsertPages(file.id, file.version, data.pageInputs);
  await deps.pagesRepo.saveExtractSummary(summary);
}
