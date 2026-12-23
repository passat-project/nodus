import { Injectable, Optional } from '@nestjs/common';
import { FILE_EVENTS } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import { inspectRootIdsWithDerived } from '../admin/storage-owners.util.js';
import { STAGING_KEY_PREFIX } from './blob-key.util.js';
import { ContentBlobService } from './content-blob.service.js';
import { FilesTrashRepository, STORAGE_TRASH_RETENTION_DAYS } from './files-trash.repository.js';
import { MinioStorageDriver } from './minio-storage.driver.js';

/** Размер пачки для очистки корзины и зависших CAS-блобов. */
const BATCH_LIMIT = 100;
/** Максимум пачек очистки корзины за один ночной прогон. */
const MAX_BATCHES_PER_RUN = 50;
/** Максимум пачек дочистки зависших `file_blobs (state = 'deleting')` за прогон. */
const MAX_DELETING_BLOB_BATCHES = 10;
/** Минимальный возраст зависшего `deleting`-блоба перед подхватом sweeper (минуты). */
const STUCK_DELETING_AGE_MINUTES = 5;
/** Минимальный возраст брошенного `files/staging/*` объекта перед удалением (2 часа). */
const STALE_STAGING_AGE_MS = 2 * 60 * 60 * 1000;
/** Верхний предел просматриваемых staging-объектов за один прогон sweeper. */
const MAX_STAGING_SCAN_PER_RUN = 5_000;
/** Максимум пачек удаления staging-ключей за один прогон sweeper. */
const MAX_STAGING_DELETE_BATCHES = 10;

/**
 * Ежедневный уборщик 30-дневной корзины, служебного мусора и CAS-хвостов (#1238, #1504):
 * 1) физически удаляет файлы старше 30 дней пачками под `FOR UPDATE SKIP LOCKED`
 *    с защитой `locked` и переводом 0-ссылочных CAS-блобов в `deleting`;
 * 2) дочищает брошенные загрузки чата (>48 ч), протухшие выгрузки и устаревшие LinkPreview;
 * 3) страховочно дочищает зависшие `file_blobs (state = 'deleting')` (>5 мин) и
 *    брошенные `files/staging/*` (>2 ч) после падений процесса/SILO.
 */
@Injectable()
export class FilesTrashPurgeSweeper {
  constructor(
    private readonly trashRepo: FilesTrashRepository,
    private readonly driver: MinioStorageDriver,
    private readonly contentBlobs: ContentBlobService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly logger: PinoLogger,
    @Optional() private readonly usageRegistry?: StorageUsageRegistry,
  ) {
    this.logger.setContext(FilesTrashPurgeSweeper.name);
  }

  /** Один проход ночной уборки корзины, служебного мусора и зависших CAS-хвостов. */
  async sweepOnce(retentionDays = STORAGE_TRASH_RETENTION_DAYS): Promise<{
    purgedCount: number;
    freedBytes: number;
    cleanedAuxCount: number;
    sweptDeletingBlobs: number;
    sweptStagingObjects: number;
  }> {
    let purgedCount = 0;
    let freedBytes = 0;
    const skippedLockedIds: string[] = [];

    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
      const result = await this.txRunner.run(async (tx) => {
        const ids = await this.trashRepo.lockExpiredTrashBatch(
          tx,
          retentionDays,
          BATCH_LIMIT,
          skippedLockedIds,
        );
        if (ids.length === 0) return null;

        let safeIds = ids;
        if (this.usageRegistry) {
          const usages = await inspectRootIdsWithDerived(tx, this.usageRegistry, ids, tx);
          safeIds = [];
          for (const id of ids) {
            if (usages.get(id)?.locked) skippedLockedIds.push(id);
            else safeIds.push(id);
          }
        }
        if (safeIds.length === 0) {
          return {
            deletingBlobs: [],
            legacyKeys: [],
            deletedIds: [],
            allDeletedIds: [],
            freedBytes: 0,
            fetched: ids.length,
          };
        }

        const collected = await this.trashRepo.collectAndDeleteInTx(tx, safeIds, {
          onlyTrashed: true,
          onlyRoots: true,
        });
        if (collected.deletedIds.length > 0) {
          await this.eventBus.emit(
            tx,
            FILE_EVENTS.PURGED,
            { fileIds: collected.deletedIds, actorId: null, freedBytes: collected.freedBytes },
            { actorId: null, aggregateType: 'file', aggregateId: collected.deletedIds[0] },
          );
          await this.eventBus.emit(
            tx,
            FILE_EVENTS.TEXT_PURGED,
            { fileIds: collected.allDeletedIds },
            { actorId: null, aggregateType: 'file', aggregateId: collected.deletedIds[0] },
          );
        }
        return { ...collected, fetched: ids.length };
      });

      if (!result) break;
      if (result.allDeletedIds.length > 0) {
        this.trashRepo.invalidateMetaCache(result.allDeletedIds);
      }
      await this.contentBlobs.finalizeDeletingBlobs(result.deletingBlobs, result.legacyKeys);
      purgedCount += result.deletedIds.length;
      freedBytes += result.freedBytes;
      if (result.fetched < BATCH_LIMIT) break;
    }

    // Ночная уборка брошенных загрузок (>48 ч), просроченных выгрузок и старых LinkPreview.
    let cleanedAuxCount = 0;
    if (this.usageRegistry) {
      const unclaimedIds = await this.usageRegistry.runCleanup('unclaimed-and-exports');
      const staleIds = await this.usageRegistry.runCleanup('stale-avatars-and-previews');
      const auxCandidates = [...new Set([...unclaimedIds, ...staleIds])];
      // Разбиваем уборку служебных файлов на чанки по 200, чтобы не превышать таймаут транзакции (10 с, #1709).
      for (let i = 0; i < auxCandidates.length; i += 200) {
        const chunk = auxCandidates.slice(i, i + 200);
        const aux = await this.txRunner.run(async (tx) => {
          const collected = await this.trashRepo.collectAndDeleteInTx(tx, chunk, {
            onlyRoots: true,
            beforeMutate: async (lockedIds) => {
              // Разворачиваем derivedFrom и разрешаем удаление СТРОГО без живых привязок (#1709).
              const fresh = await inspectRootIdsWithDerived(tx, this.usageRegistry!, lockedIds, tx);
              return lockedIds.filter((id) => {
                const rec = fresh.get(id);
                if (!rec) return true;
                if (rec.locked) return false;
                return rec.source === 'orphan' || rec.deletedContextOnly === true;
              });
            },
          });
          if (collected.allDeletedIds.length > 0) {
            await this.eventBus.emit(
              tx,
              FILE_EVENTS.TEXT_PURGED,
              { fileIds: collected.allDeletedIds },
              { actorId: null, aggregateType: 'file', aggregateId: collected.deletedIds[0] },
            );
          }
          return collected;
        });
        if (aux.allDeletedIds.length > 0) {
          this.trashRepo.invalidateMetaCache(aux.allDeletedIds);
        }
        await this.contentBlobs.finalizeDeletingBlobs(aux.deletingBlobs, aux.legacyKeys);
        cleanedAuxCount += aux.deletedIds.length;
        freedBytes += aux.freedBytes;
      }
    }

    const sweptDeletingBlobs = await this.sweepStuckDeletingBlobs();
    const sweptStagingObjects = await this.sweepStaleStagingObjects();

    if (
      purgedCount > 0 ||
      cleanedAuxCount > 0 ||
      sweptDeletingBlobs > 0 ||
      sweptStagingObjects > 0
    ) {
      this.logger.info(
        { purgedCount, cleanedAuxCount, freedBytes, sweptDeletingBlobs, sweptStagingObjects },
        'Ночная уборка 30-дневной корзины, служебных файлов и CAS-хвостов завершена',
      );
    }
    return { purgedCount, freedBytes, cleanedAuxCount, sweptDeletingBlobs, sweptStagingObjects };
  }

  /** Страховочная дочистка зависших `file_blobs (state = 'deleting')` старше 5 минут. */
  async sweepStuckDeletingBlobs(): Promise<number> {
    let totalDeleted = 0;
    const skipIds: string[] = [];
    for (let batch = 0; batch < MAX_DELETING_BLOB_BATCHES; batch++) {
      const { scanned, deleted, failedIds } = await this.contentBlobs.cleanupStuckDeletingBatch(
        STUCK_DELETING_AGE_MINUTES,
        BATCH_LIMIT,
        skipIds,
      );
      totalDeleted += deleted;
      if (failedIds.length > 0) skipIds.push(...failedIds);
      if (scanned < BATCH_LIMIT) break;
    }
    return totalDeleted;
  }

  /** Уборка брошенных временных объектов `files/staging/*` старше 2 часов (fail-safe, с лимитом). */
  async sweepStaleStagingObjects(now = Date.now()): Promise<number> {
    const cutoff = now - STALE_STAGING_AGE_MS;
    const staleKeys: string[] = [];
    let removed = 0;
    let scanned = 0;
    let batches = 0;

    try {
      for await (const obj of this.driver.listObjects(STAGING_KEY_PREFIX)) {
        scanned += 1;
        // Без даты модификации возраст неизвестен — пропускаем (fail-safe).
        if (obj.lastModified && obj.lastModified.getTime() < cutoff) {
          staleKeys.push(obj.key);
          if (staleKeys.length >= BATCH_LIMIT) {
            removed += await this.removeStagingBatch(staleKeys.splice(0, BATCH_LIMIT));
            batches += 1;
            if (batches >= MAX_STAGING_DELETE_BATCHES) break;
          }
        }
        if (scanned >= MAX_STAGING_SCAN_PER_RUN) break;
      }
      if (staleKeys.length > 0 && batches < MAX_STAGING_DELETE_BATCHES) {
        removed += await this.removeStagingBatch(staleKeys);
      }
    } catch (err) {
      this.logger.warn({ err }, 'Ошибка перечисления временных staging-объектов SILO');
    }
    return removed;
  }

  /** Удаляет пачку просроченных staging-ключей из SILO (best-effort). */
  private async removeStagingBatch(keys: string[]): Promise<number> {
    try {
      await this.driver.remove(keys);
      return keys.length;
    } catch (err) {
      this.logger.warn({ err, count: keys.length }, 'Не удалось удалить пачку staging-ключей SILO');
      return 0;
    }
  }
}
