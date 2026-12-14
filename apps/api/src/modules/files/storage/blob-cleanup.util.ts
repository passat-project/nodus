import type { PinoLogger } from 'nestjs-pino';

import type { DeletingBlobRef, FileBlobsRepository } from './file-blobs.repository.js';
import type { MinioStorageDriver } from './minio-storage.driver.js';

/** Зависимости пост-коммитной уборки удаляемых CAS-блобов и legacy-ключей. */
export interface BlobCleanupDeps {
  driver: MinioStorageDriver;
  blobsRepo: FileBlobsRepository;
  logger: PinoLogger;
}

/**
 * Выполняет fail-soft удаление физических объектов SILO и финализацию строк
 * `file_blobs (state = 'deleting')` после коммита транзакции БД (Р6, #1504).
 * Сбой SILO не откатывает транзакцию — необработанные строки дочистит sweeper.
 */
export async function finalizeDeletingBlobsOp(
  deps: BlobCleanupDeps,
  deletingBlobs: readonly DeletingBlobRef[],
  legacyKeys: readonly string[],
): Promise<{ deletedBlobs: number; failed: boolean }> {
  let failed = false;
  const uniqueLegacy = [...new Set(legacyKeys)].filter(Boolean);
  if (uniqueLegacy.length > 0) {
    try {
      await deps.driver.remove(uniqueLegacy);
    } catch (err) {
      failed = true;
      deps.logger.warn(
        { err, count: uniqueLegacy.length },
        'Не удалось удалить часть legacy-ключей SILO после коммита',
      );
    }
  }
  if (deletingBlobs.length === 0) return { deletedBlobs: 0, failed };

  const keys = deletingBlobs.map((b) => b.storageKey);
  const ids = deletingBlobs.map((b) => b.id);
  try {
    await deps.driver.remove(keys);
  } catch (err) {
    deps.logger.warn(
      { err, count: keys.length },
      'Сбой удаления CAS-блобов из SILO — оставлены в state=deleting для sweeper',
    );
    return { deletedBlobs: 0, failed: true };
  }

  try {
    const deletedBlobs = await deps.blobsRepo.deleteDeletingByIds(ids);
    return { deletedBlobs, failed };
  } catch (err) {
    deps.logger.warn(
      { err, count: ids.length },
      'Объекты SILO удалены, но строки deleting не снялись — дочистит sweeper',
    );
    return { deletedBlobs: 0, failed: true };
  }
}

/**
 * Страховочная дочистка одной пачки зависших `file_blobs (state = 'deleting')` старше
 * `olderThanMinutes` вне длинной БД-транзакции (вызывается `FilesTrashPurgeSweeper`).
 * Возвращает `failedIds`, чтобы вызывающий цикл пропустил их через `skipIds` без head-of-line.
 */
export async function cleanupStuckDeletingBatchOp(
  deps: BlobCleanupDeps,
  olderThanMinutes: number,
  limit: number,
  skipIds: readonly string[] = [],
): Promise<{ scanned: number; deleted: number; failedIds: string[] }> {
  const rows = await deps.blobsRepo.findStuckDeleting(olderThanMinutes, limit, skipIds);
  if (rows.length === 0) return { scanned: 0, deleted: 0, failedIds: [] };

  let removedIds: string[] = [];
  const failedIds: string[] = [];
  try {
    await deps.driver.remove(rows.map((r) => r.storageKey));
    removedIds = rows.map((r) => r.id);
  } catch {
    // Поштучный fallback: один проблемный ключ не должен тормозить уборку остальных.
    for (const row of rows) {
      try {
        await deps.driver.remove([row.storageKey]);
        removedIds.push(row.id);
      } catch (err) {
        failedIds.push(row.id);
        deps.logger.warn({ err, blobId: row.id }, 'Не удалось удалить зависший CAS-блоб');
      }
    }
  }
  const deleted = await deps.blobsRepo.deleteDeletingByIds(removedIds);
  return { scanned: rows.length, deleted, failedIds };
}

/**
 * Разбирает удаляемые `file_objects`, их `versions` и `derivatives` на множество
 * кандидатов `blobId` и дедуплицированную по `key` карту legacy-объектов (`blob_id IS NULL`).
 */
export function collectDeletionCandidates(
  objects: ReadonlyArray<{
    key: string;
    blobId: string | null;
    size: number;
    versions: ReadonlyArray<{ key: string; blobId: string | null; size: number }>;
  }>,
  derivatives: ReadonlyArray<{ key: string | null; blobId: string | null; size: number }>,
): { candidateBlobIds: Set<string>; legacyKeySizes: Map<string, number> } {
  const candidateBlobIds = new Set<string>();
  const legacyKeySizes = new Map<string, number>();

  for (const obj of objects) {
    if (obj.blobId) candidateBlobIds.add(obj.blobId);
    else if (!legacyKeySizes.has(obj.key)) legacyKeySizes.set(obj.key, obj.size);
    for (const v of obj.versions) {
      if (v.blobId) candidateBlobIds.add(v.blobId);
      else if (!legacyKeySizes.has(v.key)) legacyKeySizes.set(v.key, v.size);
    }
  }
  for (const d of derivatives) {
    if (d.blobId) candidateBlobIds.add(d.blobId);
    else if (d.key && !legacyKeySizes.has(d.key)) legacyKeySizes.set(d.key, d.size);
  }
  return { candidateBlobIds, legacyKeySizes };
}
