import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { FileObjectRow } from '../files.repository.js';
import type {
  FileTextPagesRepository,
  UpsertFileTextPageInput,
} from '../text/file-text-pages.repository.js';
import { buildExtractSummaryFromPages, emitFileTextExtracted } from './file-ocr.helpers.js';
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
 * внутри транзакции (#1264). При `emitEvent=true` публикует `file.text_extracted` в той же tx (I9).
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
    if (await deps.accessRegistry.isTextDenied(file.id)) {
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
    const summary = buildExtractSummaryFromPages({
      fileId: file.id,
      version: file.version,
      kind,
      totalPages: totalPages ?? summaryPages.length,
      pages: summaryPages,
      contentSha256,
      ocrError: summaryPages.some((p) => p.ocrStatus === 'failed')
        ? 'Часть страниц не удалось распознать'
        : null,
    });
    await deps.pagesRepo.saveExtractSummary(summary, tx);
    if (emitEvent && summary.ocrStatus !== 'skipped') {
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
 * Фиксирует ошибку после исчерпания попыток BullMQ (#1246, #1264):
 * для `chunk` переводит в `failed` только упавшие страницы, сохраняя готовые и `totalPages`.
 */
export async function markOcrJobFailedTx(
  deps: Pick<FileOcrPersistDeps, 'pagesRepo' | 'txRunner' | 'eventBus'>,
  job: FileOcrJobData,
  reason: string,
): Promise<void> {
  if (job.kind === 'triage') {
    await deps.pagesRepo.markExtractFailed(job.fileId, reason, job.version);
    return;
  }
  await deps.txRunner.run(async (tx) => {
    await deps.pagesRepo.lockFile(job.fileId, tx);
    await deps.pagesRepo.markPagesFailed(job.fileId, job.version, job.pages, tx);
    const allPages = await deps.pagesRepo.findByFileVersion(job.fileId, job.version, tx);
    if (allPages.length === 0) {
      await deps.pagesRepo.markExtractFailed(job.fileId, reason, job.version);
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
