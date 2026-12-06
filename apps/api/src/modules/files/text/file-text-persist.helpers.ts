import type { FileTextOcrStatus, FileTextResponse } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { FileObjectRow, FilesRepository } from '../files.repository.js';
import type { extractAttachmentText } from './file-text.extractors.js';
import { detectOcrFileKind } from './file-text.triage.js';
import type {
  FileTextPagesRepository,
  UpsertFileTextPageInput,
} from './file-text-pages.repository.js';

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
 * Сохраняет нативный текст PDF/DOCX под `lockFile` с перепроверкой приватности ADR-0050 (#1264),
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
    await deps.txRunner.run(async (tx) => {
      await deps.pagesRepo!.lockFile(file.id, tx);
      if (deps.accessRegistry && (await deps.accessRegistry.isTextDenied(file.id, tx))) {
        await deps.pagesRepo!.deleteAllByFileIds([file.id], tx);
        throw deps.onDenied();
      }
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
 * Сохраняет on-demand OCR-текст изображения под `lockFile` с перепроверкой ADR-0050 (#1264).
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
    await deps.txRunner.run(async (tx) => {
      await deps.pagesRepo!.lockFile(file.id, tx);
      if (deps.accessRegistry && (await deps.accessRegistry.isTextDenied(file.id, tx))) {
        await deps.pagesRepo!.deleteAllByFileIds([file.id], tx);
        throw deps.onDenied();
      }
      await deps.pagesRepo!.upsertPages(file.id, file.version, data.pageInputs, tx);
      await deps.pagesRepo!.saveExtractSummary(summary, tx);
    });
    return;
  }
  await deps.pagesRepo.upsertPages(file.id, file.version, data.pageInputs);
  await deps.pagesRepo.saveExtractSummary(summary);
}
