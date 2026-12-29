import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { ErrorCode } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { safeFileName } from '../../core/http/safe-file-name.js';
import type {
  FileStorageContent,
  FileStorageSaveInput,
} from '../../core/ports/file-storage.port.js';
import type { CreateFileObjectInput, FileObjectRow, FilesRepository } from './files.repository.js';
import { safeContentType } from './safe-content-type.js';
import type { FileBlobRow } from './storage/file-blobs.repository.js';

/** Потолок числа legacy-файлов (без CAS `blobId`), копируемых синхронно за один HTTP-запрос (#2006). */
export const MAX_SYNC_LEGACY_CLONE_FILES = 20;
/** Потолок суммарного объёма legacy-файлов, копируемых синхронно за один HTTP-запрос (50 МиБ, #2006). */
export const MAX_SYNC_LEGACY_CLONE_BYTES = 50 * 1024 * 1024;

/** Зависимости клонирования `FileObject` для изоляции доменов приватности (ADR-0050, #2006). */
export interface FileCloneDeps {
  repository: Pick<FilesRepository, 'findByIds' | 'createManyWithVersions'>;
  blobsRepo: {
    lockActiveByIdsInTx(
      tx: TransactionClient,
      blobIds: readonly string[],
    ): Promise<Map<string, FileBlobRow>>;
  };
  txRunner: Pick<TransactionRunner, 'run'>;
  get: (fileId: string) => Promise<FileStorageContent | null>;
  save: (input: FileStorageSaveInput, content: Readable) => Promise<{ fileId: string }>;
  remove: (fileIds: string[]) => Promise<void>;
  warn?: (meta: Record<string, unknown>, message: string) => void;
}

/**
 * Сортирует клонируемые файлы так, чтобы оригиналы создавались раньше своих
 * производных (`derivedFrom` — например, миниатюр `thumb_file_id`), позволяя
 * сразу перепривязать `derivedFrom` клона на новый `fileId`.
 */
function orderOriginalsFirst(rows: readonly FileObjectRow[]): FileObjectRow[] {
  const idSet = new Set(rows.map((r) => r.id));
  const roots: FileObjectRow[] = [];
  const children: FileObjectRow[] = [];
  for (const row of rows) {
    if (row.derivedFrom && idSet.has(row.derivedFrom)) {
      children.push(row);
    } else {
      roots.push(row);
    }
  }
  return [...roots, ...children];
}

/** Безопасно закрывает незавершённый S3-поток без необработанного события `'error'`. */
function destroyStreamSafely(stream: Readable): void {
  if (!stream.destroyed && !stream.readableEnded) {
    stream.on('error', () => undefined);
    stream.destroy();
  }
}

/**
 * Клонирует набор `FileObject` в независимые логические файлы с новыми `fileId`
 * (ADR-0050, #2006):
 * - производные файлы (`derivedFrom !== null`), чей корень отсутствует или заражён
 *   (`!cloned.has(row.derivedFrom)`), пропускаются (защита от обхода карантина);
 * - все CAS-файлы (`blobId !== null`) клонируются **одной короткой транзакцией** с
 *   `lockActiveByIdsInTx` (`ORDER BY id ASC FOR UPDATE`) без S3 I/O;
 * - legacy-файлы (или CAS-файлы с исчезнувшим в гонке блобом) копируются потоком через
 *   `get → save` в пределах потолка `MAX_SYNC_LEGACY_CLONE_FILES` / `MAX_SYNC_LEGACY_CLONE_BYTES`
 *   с гарантированным закрытием потока в `try/finally`;
 * - при ошибке посреди пачки уже созданные клоны удаляются с логированием `warn` при сбое уборки.
 */
export async function cloneFileObjects(
  deps: FileCloneDeps,
  fileIds: readonly string[],
  ownerId: string,
): Promise<Map<string, string>> {
  const uniqueIds = [...new Set(fileIds)];
  if (uniqueIds.length === 0) return new Map();

  const rows = (await deps.repository.findByIds(uniqueIds)).filter(
    (row) => row.scanStatus !== 'infected',
  );
  if (rows.length === 0) return new Map();

  const ordered = orderOriginalsFirst(rows);
  const cloned = new Map<string, string>();
  const createdIds: string[] = [];

  try {
    // 1. Батчевое CAS-клонирование в одной транзакции (0 байт S3 I/O, детерминированный FOR UPDATE).
    const casCandidates = ordered.filter((row) => row.blobId !== null);
    const legacyFallback: FileObjectRow[] = [];

    if (casCandidates.length > 0) {
      const casBlobIds = casCandidates.map((row) => row.blobId!);
      const batchResult = await deps.txRunner.run(async (tx: TransactionClient) => {
        const lockedBlobs = await deps.blobsRepo.lockActiveByIdsInTx(tx, casBlobIds);
        const batchCloned = new Map<string, string>();
        const toInsert: CreateFileObjectInput[] = [];
        const missed: FileObjectRow[] = [];
        for (const row of casCandidates) {
          if (row.derivedFrom !== null && !batchCloned.has(row.derivedFrom)) {
            // Корень мог оказаться legacy-файлом (будет клонирован на шаге 2) либо заражённым/удалённым.
            if (ordered.some((r) => r.id === row.derivedFrom && r.blobId === null)) {
              missed.push(row);
            }
            continue;
          }
          const blob = lockedBlobs.get(row.blobId!);
          if (!blob) {
            missed.push(row);
            continue;
          }
          const newId = randomUUID();
          toInsert.push({
            id: newId,
            ownerId,
            bucket: blob.bucket,
            key: blob.storageKey,
            blobId: blob.id,
            name: safeFileName(row.name),
            mime: safeContentType(row.mime),
            size: row.size,
            derivedFrom:
              row.derivedFrom !== null ? (batchCloned.get(row.derivedFrom) ?? null) : null,
          });
          batchCloned.set(row.id, newId);
        }
        await deps.repository.createManyWithVersions(toInsert, tx);
        return { batchCloned, missed };
      });
      for (const [oldId, newId] of batchResult.batchCloned) {
        cloned.set(oldId, newId);
        createdIds.push(newId);
      }
      legacyFallback.push(...batchResult.missed);
    }

    // 2. Потоковое копирование legacy-файлов (blobId === null) в пределах синхронного бюджета HTTP.
    const legacyRows = orderOriginalsFirst([
      ...ordered.filter((row) => row.blobId === null),
      ...legacyFallback,
    ]).filter((row) => {
      if (row.derivedFrom === null) return true;
      return (
        cloned.has(row.derivedFrom) ||
        ordered.some((r) => r.id === row.derivedFrom && r.blobId === null)
      );
    });

    if (legacyRows.length > 0) {
      const totalBytes = legacyRows.reduce((sum, row) => sum + Math.max(0, row.size), 0);
      if (
        legacyRows.length > MAX_SYNC_LEGACY_CLONE_FILES ||
        totalBytes > MAX_SYNC_LEGACY_CLONE_BYTES
      ) {
        throw new DomainException(
          ErrorCode.PAYLOAD_TOO_LARGE,
          'Too many legacy attachments to clone synchronously into confidential conversation',
          { files: legacyRows.length, totalBytes },
        );
      }

      for (const row of legacyRows) {
        if (row.derivedFrom !== null && !cloned.has(row.derivedFrom)) continue;
        const mappedDerivedFrom =
          row.derivedFrom !== null ? (cloned.get(row.derivedFrom) ?? null) : null;
        const content = await deps.get(row.id);
        if (!content) continue;
        let saved: { fileId: string };
        try {
          saved = await deps.save(
            {
              ownerId,
              name: content.name,
              mime: content.mime,
              size: content.size,
              ...(mappedDerivedFrom ? { derivedFrom: mappedDerivedFrom } : {}),
            },
            content.stream,
          );
        } finally {
          destroyStreamSafely(content.stream);
        }
        cloned.set(row.id, saved.fileId);
        createdIds.push(saved.fileId);
      }
    }

    return cloned;
  } catch (err) {
    if (createdIds.length > 0) {
      await deps.remove(createdIds).catch((cleanupErr: unknown) => {
        deps.warn?.(
          { err: cleanupErr, orphanedCount: createdIds.length, orphanedIds: createdIds },
          'Не удалось удалить промежуточные клоны файлов после сбоя клонирования',
        );
      });
    }
    throw err;
  }
}
