import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { FileObjectRow } from '../files.repository.js';
import type {
  FileTextPageRow,
  FileTextPagesRepository,
  LockedFileState,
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

/** Безопасно читает страницы версии (устойчиво к неполным мокам в unit-тестах). */
async function readPagesSafe(
  pagesRepo: FileTextPagesRepository,
  fileId: string,
  version: number,
  tx: Prisma.TransactionClient,
  fallback: readonly UpsertFileTextPageInput[] = [],
): Promise<FileTextPageRow[]> {
  if (typeof pagesRepo.findByFileVersion !== 'function') return fallback.map((p) => ({ ...p }));
  const rows = await pagesRepo.findByFileVersion(fileId, version, tx);
  return rows.length > 0 ? rows : fallback.map((p) => ({ ...p }));
}

/** Безопасно читает сохранённое `totalPages` версии (устойчиво к неполным мокам в unit-тестах). */
function readTotalPagesSafe(
  pagesRepo: FileTextPagesRepository,
  fileId: string,
  version: number,
  tx: Prisma.TransactionClient,
): Promise<number | null> {
  return typeof pagesRepo.findExtractTotalPages === 'function'
    ? pagesRepo.findExtractTotalPages(fileId, version, tx)
    : Promise.resolve(null);
}

/** Безопасно читает метаданные сводки версии (с фолбэком на `findExtractTotalPages` для моков). */
async function readExtractMetaSafe(
  pagesRepo: FileTextPagesRepository,
  fileId: string,
  version: number,
  tx: Prisma.TransactionClient,
): Promise<{
  kind: 'pdf' | 'docx' | 'image';
  totalPages: number | null;
  contentSha256?: string | null;
}> {
  if (typeof pagesRepo.findExtractMeta === 'function') {
    const meta = await pagesRepo.findExtractMeta(fileId, version, tx);
    if (meta) return meta;
  }
  const totalPages = await readTotalPagesSafe(pagesRepo, fileId, version, tx);
  return { kind: 'pdf', totalPages };
}

/** Сохраняет пересчитанную сводку OCR и при наличии готовых страниц эмитит `file.text_extracted`. */
async function saveSummaryAndMaybeEmit(
  deps: Pick<FileOcrPersistDeps, 'pagesRepo' | 'eventBus'>,
  tx: Prisma.TransactionClient,
  params: Parameters<typeof buildExtractSummaryFromPages>[0] & { emitEvent: boolean },
): Promise<void> {
  const summary = buildExtractSummaryFromPages(params);
  await deps.pagesRepo.saveExtractSummary(summary, tx);
  if (
    params.emitEvent &&
    summary.ocrStatus !== 'skipped' &&
    params.pages.some((p) => p.ocrStatus === 'ready')
  ) {
    await emitFileTextExtracted(deps.eventBus, tx, {
      fileId: params.fileId,
      version: params.version,
      kind: params.kind,
      summary,
      pages: params.pages,
    });
  }
}

/**
 * Берёт `FOR UPDATE` на строке `file_objects` и проверяет допустимость записи внутри `tx`:
 * - при удалении (`deletedAt`), карантине (`infected`) или вето приватности ADR-0050 сносит кэш;
 * - при отсутствии строки или смене `version` (устаревший v1 против v2) отменяет запись, не трогая v2;
 * - при успехе возвращает актуальное состояние `LockedFileState` (вкл. `version` для triage без версии).
 */
async function guardLockedFile(
  deps: Pick<FileOcrPersistDeps, 'pagesRepo' | 'accessRegistry'>,
  fileId: string,
  expectedVersion: number | undefined,
  tx: Prisma.TransactionClient,
): Promise<LockedFileState | null> {
  const locked = await deps.pagesRepo.lockFile(fileId, tx);
  if (!locked) return null;
  if (locked.deletedAt !== null || locked.scanStatus === 'infected') {
    await deps.pagesRepo.deleteAllByFileIds([fileId], tx);
    return null;
  }
  if (expectedVersion !== undefined && locked.version !== expectedVersion) {
    return null;
  }
  if (await deps.accessRegistry.isTextDenied(fileId, tx)) {
    await deps.pagesRepo.deleteAllByFileIds([fileId], tx);
    return null;
  }
  return locked;
}

/**
 * Атомарно сохраняет страницы и сводку OCR под `lockFile`, перепроверяя приватность ADR-0050
 * и актуальность версии файла внутри той же транзакции `tx` (#1264). При `emitEvent=true` публикует
 * `file.text_extracted` только если есть хотя бы одна готовая страница и итог не `skipped` (I9).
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
    if (!(await guardLockedFile(deps, file.id, file.version, tx))) {
      aborted = true;
      return;
    }
    if (pages.length > 0) {
      await deps.pagesRepo.upsertPages(file.id, file.version, pages, tx);
    }
    const summaryPages = await readPagesSafe(deps.pagesRepo, file.id, file.version, tx, pages);
    const existingTotal =
      totalPages === null && kind !== 'docx'
        ? await readTotalPagesSafe(deps.pagesRepo, file.id, file.version, tx)
        : null;
    const resolvedTotal =
      kind === 'docx' ? null : (totalPages ?? existingTotal ?? summaryPages.length);
    await saveSummaryAndMaybeEmit(deps, tx, {
      fileId: file.id,
      version: file.version,
      kind,
      totalPages: resolvedTotal,
      pages: summaryPages,
      contentSha256,
      ocrError: summaryPages.some((p) => p.ocrStatus === 'failed')
        ? 'Часть страниц не удалось распознать'
        : null,
      emitEvent,
    });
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
    if (!(await guardLockedFile(deps, file.id, file.version, tx))) {
      aborted = true;
      return;
    }
    const existingPages = await readPagesSafe(deps.pagesRepo, file.id, file.version, tx);
    const merged = mergePdfTriageWithExisting(initialPages, ocrNeeded, existingPages);
    remainingOcrPages = merged.remainingOcrPages;
    if (merged.pagesToWrite.length > 0) {
      await deps.pagesRepo.upsertPages(file.id, file.version, merged.pagesToWrite, tx);
    }
    const summaryPages = await readPagesSafe(
      deps.pagesRepo,
      file.id,
      file.version,
      tx,
      merged.pagesToWrite,
    );
    await saveSummaryAndMaybeEmit(deps, tx, {
      fileId: file.id,
      version: file.version,
      kind: 'pdf',
      totalPages,
      pages: summaryPages,
      contentSha256,
      ocrError: summaryPages.some((p) => p.ocrStatus === 'failed')
        ? 'Часть страниц не удалось распознать'
        : null,
      emitEvent: remainingOcrPages.length === 0 || merged.hasReady,
    });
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
    if (!(await guardLockedFile(deps, file.id, file.version, tx))) {
      aborted = true;
      needsOcr = false;
      return;
    }
    const existing = await readPagesSafe(deps.pagesRepo, file.id, file.version, tx);
    const existingTotal = await readTotalPagesSafe(deps.pagesRepo, file.id, file.version, tx);
    const allDone =
      existing.length > 0 &&
      existing.every((p) => p.ocrStatus === 'ready' || p.ocrStatus === 'skipped');
    let summaryPages = existing;
    if (allDone) {
      needsOcr = false;
    } else {
      // Если уже есть готовые страницы (частичный многостраничный TIFF) — не затираем их `pending`.
      const toPending = (page: number): UpsertFileTextPageInput => ({
        page,
        text: '',
        source: 'ocr',
        confidence: null,
        ocrStatus: 'pending',
      });
      const toWrite =
        existing.length === 0
          ? [toPending(1)]
          : existing.filter((p) => p.ocrStatus === 'failed').map((p) => toPending(p.page));
      if (toWrite.length > 0) await deps.pagesRepo.upsertPages(file.id, file.version, toWrite, tx);
      summaryPages = await readPagesSafe(deps.pagesRepo, file.id, file.version, tx, toWrite);
    }
    await saveSummaryAndMaybeEmit(deps, tx, {
      fileId: file.id,
      version: file.version,
      kind: 'image',
      totalPages: existingTotal ?? Math.max(1, summaryPages.length),
      pages: summaryPages,
      contentSha256,
      ocrError: null,
      emitEvent: false,
    });
  });
  return { aborted, needsOcr };
}

/**
 * Фиксирует ошибку после исчерпания попыток BullMQ под `lockFile` в единой транзакции (#1246, #1264):
 * - перепроверяет `isTextDenied(fileId, tx)` (ADR-0050);
 * - пробрасывает `tx` в `markExtractFailed`, исключая self-deadlock на FK `file_objects`;
 * - для `triage` при наличии уже готовых `ready`-страниц пересчитывает сводку (`partial`/`ready` + `ocrError`),
 *   не затирая распознанный текст в `failed`;
 * - для `chunk` переводит в `failed` только упавшие страницы, сохраняя готовые и `totalPages`.
 */
export async function markOcrJobFailedTx(
  deps: FileOcrPersistDeps,
  job: FileOcrJobData,
  reason: string,
): Promise<void> {
  await deps.txRunner.run(async (tx) => {
    const locked = await guardLockedFile(deps, job.fileId, job.version, tx);
    if (!locked) {
      return;
    }
    if (job.kind === 'triage') {
      const effectiveVersion = job.version ?? locked.version;
      const existingPages = await readPagesSafe(deps.pagesRepo, job.fileId, effectiveVersion, tx);
      if (existingPages.some((p) => p.ocrStatus === 'ready')) {
        const meta = await readExtractMetaSafe(deps.pagesRepo, job.fileId, effectiveVersion, tx);
        await saveSummaryAndMaybeEmit(deps, tx, {
          fileId: job.fileId,
          version: effectiveVersion,
          kind: meta.kind,
          totalPages: meta.kind === 'docx' ? null : (meta.totalPages ?? existingPages.length),
          pages: existingPages,
          ...(meta.contentSha256 !== undefined ? { contentSha256: meta.contentSha256 } : {}),
          ocrError: reason.slice(0, 300),
          emitEvent: false,
        });
        return;
      }
      await deps.pagesRepo.markExtractFailed(job.fileId, reason, effectiveVersion, tx);
      return;
    }
    // Для многостраничного изображения (TIFF/HEIC) `job.pages` всегда `[1]` — помечаем failed
    // также все оставшиеся `pending`-страницы, чтобы они не зависли навсегда в `pending` (#1269).
    let failedPages = job.pages;
    if (job.fileKind === 'image') {
      const before = await deps.pagesRepo.findByFileVersion(job.fileId, job.version, tx);
      const pendingPages = before.filter((p) => p.ocrStatus === 'pending').map((p) => p.page);
      failedPages = [...new Set([...job.pages, ...pendingPages])];
    }
    await deps.pagesRepo.markPagesFailed(job.fileId, job.version, failedPages, tx);
    const allPages = await deps.pagesRepo.findByFileVersion(job.fileId, job.version, tx);
    if (allPages.length === 0) {
      await deps.pagesRepo.markExtractFailed(job.fileId, reason, job.version, tx);
      return;
    }
    const existingTotal = await readTotalPagesSafe(deps.pagesRepo, job.fileId, job.version, tx);
    await saveSummaryAndMaybeEmit(deps, tx, {
      fileId: job.fileId,
      version: job.version,
      kind: job.fileKind,
      totalPages: existingTotal ?? allPages.length,
      pages: allPages,
      contentSha256: job.contentSha256,
      ocrError: reason.slice(0, 300),
      emitEvent: true,
    });
  });
}
