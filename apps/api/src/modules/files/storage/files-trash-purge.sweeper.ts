import { Injectable, Optional } from '@nestjs/common';
import { FILE_EVENTS } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import { FilesTrashRepository, STORAGE_TRASH_RETENTION_DAYS } from './files-trash.repository.js';
import { MinioStorageDriver } from './minio-storage.driver.js';

const BATCH_LIMIT = 100;
const MAX_BATCHES_PER_RUN = 50;

/**
 * Ежедневный уборщик 30-дневной корзины и служебного мусора (#1238):
 * 1) физически удаляет файлы старше 30 дней пачками под `FOR UPDATE SKIP LOCKED`
 *    с must-be-fresh проверкой `locked` внутри той же транзакции и публикацией
 *    `file.purged` + `file.text_purged` (ADR-0050);
 * 2) дочищает брошенные загрузки чата (>48 ч), протухшие выгрузки и устаревшие
 *    картинки `LinkPreview` через контрибьюторов `StorageUsageRegistry`.
 */
@Injectable()
export class FilesTrashPurgeSweeper {
  constructor(
    private readonly trashRepo: FilesTrashRepository,
    private readonly driver: MinioStorageDriver,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly logger: PinoLogger,
    @Optional() private readonly usageRegistry?: StorageUsageRegistry,
  ) {
    this.logger.setContext(FilesTrashPurgeSweeper.name);
  }

  /** Один проход ночной уборки корзины и служебного мусора. */
  async sweepOnce(retentionDays = STORAGE_TRASH_RETENTION_DAYS): Promise<{
    purgedCount: number;
    freedBytes: number;
    cleanedAuxCount: number;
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
          const usages = await this.usageRegistry.inspectFileIds(ids, tx);
          safeIds = [];
          for (const id of ids) {
            if (usages.get(id)?.locked) skippedLockedIds.push(id);
            else safeIds.push(id);
          }
        }
        if (safeIds.length === 0) {
          return {
            keys: [],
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
            { fileIds: collected.deletedIds, purgedBy: null },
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
      if (result.keys.length > 0) {
        await this.driver.remove(result.keys).catch((err) => {
          this.logger.warn(
            { err, keys: result.keys.length },
            'Часть ключей SILO не удалилась при очистке корзины',
          );
        });
      }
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
      if (auxCandidates.length > 0) {
        const aux = await this.txRunner.run(async (tx) => {
          const collected = await this.trashRepo.collectAndDeleteInTx(tx, auxCandidates, {
            onlyRoots: true,
            beforeMutate: async (lockedIds) => {
              const fresh = await this.usageRegistry!.inspectFileIds(lockedIds, tx);
              return lockedIds.filter((id) => {
                const rec = fresh.get(id);
                return (
                  !rec ||
                  (!rec.locked &&
                    (rec.source === 'orphan' ||
                      rec.source === 'export' ||
                      rec.source === 'link_preview'))
                );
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
        if (aux.keys.length > 0) {
          await this.driver.remove(aux.keys).catch(() => undefined);
        }
        cleanedAuxCount = aux.deletedIds.length;
        freedBytes += aux.freedBytes;
      }
    }

    if (purgedCount > 0 || cleanedAuxCount > 0) {
      this.logger.info(
        { purgedCount, cleanedAuxCount, freedBytes },
        'Ночная уборка 30-дневной корзины и служебных файлов завершена',
      );
    }
    return { purgedCount, freedBytes, cleanedAuxCount };
  }
}
