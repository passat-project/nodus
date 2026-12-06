import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { FileObjectRow } from '../files.repository.js';
import type {
  FileTextPagesRepository,
  UpsertFileTextPageInput,
} from '../text/file-text-pages.repository.js';
import {
  buildExtractSummaryFromPages,
  emitFileTextExtracted,
  mergePdfTriageWithExisting,
} from './file-ocr.helpers.js';
import type { FileOcrJobData } from './file-ocr.queue.js';

/** Зависимости транзакционной записи результатов OCR (вынесено из FileOcrService по I5, #1264). */
export interface FileOcrPersistDeps {
  pagesRepo: FileTextPagesRepository;
  accessRegistry: FileAccessRegistry;
  txRunner: TransactionRunner;
  eventBus: EventBus;
}

/**
 * Атомарно сохраняет страницы и сводку OCR под `lockFile`, перепроверяя приватность ADR-0050
 * внутри той же транзакции `tx` (#1264). При `emitEvent=true` публикует `file.text_extracted`
 * только если есть хотя бы одна готовая страница и итог не `skipped` (I9).
 */
export async function persistOcrPagesTx(
  deps: FileOcrPersistDeps,
  input: {
    file: Pick<FileObjectRow, 'id' | 'version'>;
    kind: 'pdf' | 'docx' | 'image';
    totalPages: number | null;
    pages: readonly UpsertFileTextPageInput[];
    contentSha256: string;
    emitEvent: boolean;
  },
): Promise<boolean> {
  const { file, kind, totalPages, pages, contentSha256, emitEvent } = input;
  let aborted = false;
  await deps.txRunner.run(async (tx) => {
    await deps.pagesRepo.lockFile(file.id, tx);
    if (await deps.accessRegistry.isTextDenied(file.id, tx)) {
      await deps.pagesRepo.deleteAllByFileIds([file.id], tx);
      aborted = true;
      return;
    }
    if (pages.length > 0) {
      await deps.pagesRepo.upsertPages(file.id, file.version, pages, tx);
    }
    const allPages =
      typeof deps.pagesRepo.findByFileVersion === 'function'
        ? await deps.pagesRepo.findByFileVersion(file.id, file.version, tx)
        : pages.map((p) => ({ ...p }));
    const summaryPages = allPages.length > 0 ? allPages : pages.map((p) => ({ ...p }));
    const existingTotal =
      totalPages === null &&
      kind !== 'docx' &&
      typeof deps.pagesRepo.findExtractTotalPages === 'function'
        ? await deps.pagesRepo.findExtractTotalPages(file.id, file.version, tx)
        : null;
    const resolvedTotal =
      kind === 'docx' ? null : (totalPages ?? existingTotal ?? summaryPages.length);
    const summary = buildExtractSummaryFromPages({
      fileId: file.id,
      version: file.version,
      kind,
      totalPages: resolvedTotal,
      pages: summaryPages,
      contentSha256,
      ocrError: summaryPages.some((p) => p.ocrStatus === 'failed')
        ? 'Часть страниц не удалось распознать'
        : null,
    });
    await deps.pagesRepo.saveExtractSummary(summary, tx);
    if (
      emitEvent &&
      summary.ocrStatus !== 'skipped' &&
      summaryPages.some((p) => p.ocrStatus === 'ready')
    ) {
      await emitFileTextExtracted(deps.eventBus, tx, {
        fileId: file.id,
        version: file.version,
        kind,
        summary,
        pages: summaryPages,
      });
    }
  });
  return !aborted;
}

/**
 * Атомарно выполняет повторно-безопасный PDF triage под `lockFile` (#1264):
 * читает уже готовые OCR-страницы внутри транзакции, исключая TOCTOU-затирание
 * свежих `ready`-страниц в `pending`, и возвращает только оставшиеся к OCR номера страниц.
 */
export async function persistPdfTriageTx(
  deps: FileOcrPersistDeps,
  input: {
    file: Pick<FileObjectRow, 'id' | 'version'>;
    initialPages: readonly UpsertFileTextPageInput[];
    ocrNeeded: readonly number[];
    totalPages: number;
    contentSha256: string;
  },
): Promise<{ aborted: boolean; remainingOcrPages: number[] }> {
  const { file, initialPages, ocrNeeded, totalPages, contentSha256 } = input;
  let aborted = false;
  let remainingOcrPages: number[] = [];
  await deps.txRunner.run(async (tx) => {
    await deps.pagesRepo.lockFile(file.id, tx);
    if (await deps.accessRegistry.isTextDenied(file.id, tx)) {
      await deps.pagesRepo.deleteAllByFileIds([file.id], tx);
      aborted = true;
      return;
    }
    const existingPages =
      typeof deps.pagesRepo.findByFileVersion === 'function'
        ? await deps.pagesRepo.findByFileVersion(file.id, file.version, tx)
        : [];
    const merged = mergePdfTriageWithExisting(initialPages, ocrNeeded, existingPages);
    remainingOcrPages = merged.remainingOcrPages;
    if (merged.pagesToWrite.length > 0) {
      await deps.pagesRepo.upsertPages(file.id, file.version, merged.pagesToWrite, tx);
    }
    const allPages =
      typeof deps.pagesRepo.findByFileVersion === 'function'
        ? await deps.pagesRepo.findByFileVersion(file.id, file.version, tx)
        : merged.pagesToWrite.map((p) => ({ ...p }));
    const summaryPages =
      allPages.length > 0 ? allPages : merged.pagesToWrite.map((p) => ({ ...p }));
    const summary = buildExtractSummaryFromPages({
      fileId: file.id,
      version: file.version,
      kind: 'pdf',
      totalPages,
      pages: summaryPages,
      contentSha256,
      ocrError: summaryPages.some((p) => p.ocrStatus === 'failed')
        ? 'Часть страниц не удалось распознать'
        : null,
    });
    await deps.pagesRepo.saveExtractSummary(summary, tx);
    const shouldEmit = remainingOcrPages.length === 0 || merged.hasReady;
    if (
      shouldEmit &&
      summary.ocrStatus !== 'skipped' &&
      summaryPages.some((p) => p.ocrStatus === 'ready')
    ) {
      await emitFileTextExtracted(deps.eventBus, tx, {
        fileId: file.id,
        version: file.version,
        kind: 'pdf',
        summary,
        pages: summaryPages,
      });
    }
  });
  return { aborted, remainingOcrPages };
}

/**
 * Атомарно выполняет triage изображения (включая многостраничные TIFF/HEIC) под `lockFile` (#1264):
 * считает файл готовым только если все страницы уже `ready`/`skipped` (не сбрасывая `totalPages`),
 * а при наличии упавших/отсутствующих страниц ставит повторный OCR.
 */
export async function persistImageTriageTx(
  deps: FileOcrPersistDeps,
  input: {
    file: Pick<FileObjectRow, 'id' | 'version'>;
    contentSha256: string;
  },
): Promise<{ aborted: boolean; needsOcr: boolean }> {
  const { file, contentSha256 } = input;
  let aborted = false;
  let needsOcr = true;
  await deps.txRunner.run(async (tx) => {
    await deps.pagesRepo.lockFile(file.id, tx);
    if (await deps.accessRegistry.isTextDenied(file.id, tx)) {
      await deps.pagesRepo.deleteAllByFileIds([file.id], tx);
      aborted = true;
      needsOcr = false;
      return;
    }
    const existing =
      typeof deps.pagesRepo.findByFileVersion === 'function'
        ? await deps.pagesRepo.findByFileVersion(file.id, file.version, tx)
        : [];
    const existingTotal =
      typeof deps.pagesRepo.findExtractTotalPages === 'function'
        ? await deps.pagesRepo.findExtractTotalPages(file.id, file.version, tx)
        : null;
    const allDone =
      existing.length > 0 &&
      existing.every((p) => p.ocrStatus === 'ready' || p.ocrStatus === 'skipped');
    if (allDone) {
      needsOcr = false;
      const summary = buildExtractSummaryFromPages({
        fileId: file.id,
        version: file.version,
        kind: 'image',
        totalPages: existingTotal ?? existing.length,
        pages: existing,
        contentSha256,
        ocrError: null,
      });
      await deps.pagesRepo.saveExtractSummary(summary, tx);
      return;
    }
    // Если уже есть готовые страницы (частичный многостраничный TIFF) — не затираем их `pending`.
    const toWrite: UpsertFileTextPageInput[] =
      existing.length === 0
        ? [{ page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'pending' }]
        : existing
            .filter((p) => p.ocrStatus === 'failed')
            .map((p) => ({
              page: p.page,
              text: '',
              source: 'ocr',
              confidence: null,
              ocrStatus: 'pending',
            }));
    if (toWrite.length > 0) {
      await deps.pagesRepo.upsertPages(file.id, file.version, toWrite, tx);
    }
    const afterPages =
      typeof deps.pagesRepo.findByFileVersion === 'function'
        ? await deps.pagesRepo.findByFileVersion(file.id, file.version, tx)
        : toWrite.map((p) => ({ ...p }));
    const summaryPages = afterPages.length > 0 ? afterPages : toWrite.map((p) => ({ ...p }));
    const summary = buildExtractSummaryFromPages({
      fileId: file.id,
      version: file.version,
      kind: 'image',
      totalPages: existingTotal ?? Math.max(1, summaryPages.length),
      pages: summaryPages,
      contentSha256,
      ocrError: null,
    });
    await deps.pagesRepo.saveExtractSummary(summary, tx);
  });
  return { aborted, needsOcr };
}

/**
 * Фиксирует ошибку после исчерпания попыток BullMQ под `lockFile` в единой транзакции (#1246, #1264):
 * - перепроверяет `isTextDenied(fileId, tx)` (ADR-0050);
 * - пробрасывает `tx` в `markExtractFailed`, исключая self-deadlock на FK `file_objects`;
 * - для `chunk` переводит в `failed` только упавшие страницы, сохраняя готовые и `totalPages`.
 */
export async function markOcrJobFailedTx(
  deps: FileOcrPersistDeps,
  job: FileOcrJobData,
  reason: string,
): Promise<void> {
  await deps.txRunner.run(async (tx) => {
    await deps.pagesRepo.lockFile(job.fileId, tx);
    if (await deps.accessRegistry.isTextDenied(job.fileId, tx)) {
      await deps.pagesRepo.deleteAllByFileIds([job.fileId], tx);
      return;
    }
    if (job.kind === 'triage') {
      await deps.pagesRepo.markExtractFailed(job.fileId, reason, job.version, tx);
      return;
    }
    await deps.pagesRepo.markPagesFailed(job.fileId, job.version, job.pages, tx);
    const allPages = await deps.pagesRepo.findByFileVersion(job.fileId, job.version, tx);
    if (allPages.length === 0) {
      await deps.pagesRepo.markExtractFailed(job.fileId, reason, job.version, tx);
      return;
    }
    const existingTotal =
      typeof deps.pagesRepo.findExtractTotalPages === 'function'
        ? await deps.pagesRepo.findExtractTotalPages(job.fileId, job.version, tx)
        : null;
    const summary = buildExtractSummaryFromPages({
      fileId: job.fileId,
      version: job.version,
      kind: job.fileKind,
      totalPages: existingTotal ?? allPages.length,
      pages: allPages,
      contentSha256: job.contentSha256,
      ocrError: reason.slice(0, 300),
    });
    await deps.pagesRepo.saveExtractSummary(summary, tx);
    if (allPages.some((p) => p.ocrStatus === 'ready')) {
      await emitFileTextExtracted(deps.eventBus, tx, {
        fileId: job.fileId,
        version: job.version,
        kind: job.fileKind,
        summary,
        pages: allPages,
      });
    }
  });
}
