import { Injectable, Optional } from '@nestjs/common';
import type {
  AuthUser,
  StorageCleanupSummary,
  StorageMutationResult,
  StorageS3ScanResult,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import { FileStorageProvider } from '../file-storage.provider.js';
import {
  FilesVersionsPruneRepository,
  PRUNE_VERSIONS_BATCH_LIMIT,
} from '../storage/files-versions-prune.repository.js';
import { StorageIndexRepository } from './storage-index.repository.js';
import { StorageIndexService } from './storage-index.service.js';
import { StorageMaintenanceQueue } from './storage-maintenance.queue.js';
import { StorageOverviewRepository } from './storage-overview.repository.js';
import {
  findHiddenRootIds,
  findHiddenRootIdsByDerivedMap,
  inspectRootIdsWithDerived,
} from './storage-owners.util.js';
import {
  isUsageHiddenFromScope,
  normalizeStorageScope,
  storageVisibilityScopeFor,
  type StorageVisibilityScope,
} from './storage-privacy.util.js';
import { StorageS3OrphansService } from './storage-s3-orphans.service.js';

/** Максимум батчей прореживания промежуточных версий за один HTTP-вызов. */
const MAX_PRUNE_VERSION_BATCHES = 50;

/**
 * Сервис безопасной 1-кликовой уборки раздела «Хранилище → Уборка» (#1238, #1709):
 * промежуточные версии ONLYOFFICE, брошенные загрузки (>48 ч) + старые выгрузки CSV,
 * устаревший кэш картинок `LinkPreview` и двухшаговая сверка бакета SILO.
 * Выделен из `StorageAdminService` по I5 (≤ 300 строк).
 */
@Injectable()
export class StorageCleanupService {
  constructor(
    private readonly indexRepo: StorageIndexRepository,
    private readonly overviewRepo: StorageOverviewRepository,
    private readonly versionsPrune: FilesVersionsPruneRepository,
    private readonly s3Orphans: StorageS3OrphansService,
    private readonly indexService: StorageIndexService,
    private readonly storage: FileStorageProvider,
    private readonly usageRegistry: StorageUsageRegistry,
    private readonly txRunner: TransactionRunner,
    @Optional() private readonly maintenanceQueue?: StorageMaintenanceQueue,
  ) {}

  /** Сводка кандидатов безопасной 1-кликовой уборки с учётом доменов видимости `scope` (#1709). */
  async summary(
    scopeOrFlag: StorageVisibilityScope | boolean = true,
  ): Promise<StorageCleanupSummary> {
    const scope = normalizeStorageScope(scopeOrFlag);
    const oldVersions = await this.versionsPrune.summarizeOldVersions(scope);
    const [candidates, s3Orphans] = await Promise.all([
      this.usageRegistry.collectCleanupCandidates(),
      this.s3Orphans.getLastScanSummary(),
    ]);
    let unclaimedIds = candidates.unclaimedAndExports;
    let staleIds = candidates.staleAvatarsAndPreviews;
    // Must-be-fresh отсев скрытых для данного профиля видимости кандидатов (включая дериваты).
    const allIds = [...new Set([...unclaimedIds, ...staleIds])];
    if (allIds.length > 0) {
      const derivedToRoot = await this.indexRepo.loadDerivedToRootMap(allIds);
      const hiddenSet = await findHiddenRootIdsByDerivedMap(
        this.usageRegistry,
        allIds,
        derivedToRoot,
        scope,
      );
      unclaimedIds = unclaimedIds.filter((id) => !hiddenSet.has(id));
      staleIds = staleIds.filter((id) => !hiddenSet.has(id));
    }
    const [unclaimedAndExports, staleAvatarsAndPreviews] = await Promise.all([
      this.overviewRepo.sumReclaimableBytesByFileIds(unclaimedIds, scope),
      this.overviewRepo.sumReclaimableBytesByFileIds(staleIds, scope),
    ]);
    return {
      oldVersions,
      unclaimedAndExports,
      staleAvatarsAndPreviews,
      s3Orphans,
    };
  }

  /** Батчевая уборка промежуточных версий ONLYOFFICE (LIMIT 200 на tx, защита доменов приватности). */
  async pruneOldVersions(
    scopeOrFlag: StorageVisibilityScope | boolean = true,
  ): Promise<StorageMutationResult> {
    const scope = normalizeStorageScope(scopeOrFlag);
    let affectedCount = 0;
    let freedBytes = 0;
    const skippedIds: string[] = [];
    for (let batch = 0; batch < MAX_PRUNE_VERSION_BATCHES; batch++) {
      const res = await this.txRunner.run((tx) =>
        this.versionsPrune.pruneOldVersionsInTx(tx, {
          batchLimit: PRUNE_VERSIONS_BATCH_LIMIT,
          visibilityScope: scope,
          reportExcludeConfidential: true,
          skipIds: skippedIds,
          beforePrune: async (lockedIds) => {
            const hiddenSet = await findHiddenRootIds(tx, this.usageRegistry, lockedIds, scope, tx);
            const safe: string[] = [];
            for (const id of lockedIds) {
              if (hiddenSet.has(id)) skippedIds.push(id);
              else safe.push(id);
            }
            return safe;
          },
          isConfidentialRootIds: (rootIds) =>
            findHiddenRootIds(tx, this.usageRegistry, rootIds, scope, tx),
        }),
      );
      if (res.fetchedRoots === 0) break;
      await this.storage.finalizeDeletingBlobs(res.deletingBlobs, res.legacyKeys);
      affectedCount += res.affectedCount;
      freedBytes += res.freedBytes;
      if (res.fetchedRoots < PRUNE_VERSIONS_BATCH_LIMIT) break;
    }
    if (affectedCount > 0) {
      if (this.maintenanceQueue) {
        await this.maintenanceQueue.enqueueReindexAll();
      } else {
        await this.indexService.reindexAll({ silentIfBusy: true });
      }
    }
    return { affectedCount, freedBytes };
  }

  /** Уборка брошенных непривязанных загрузок чата (>48 ч) и просроченных выгрузок CSV. */
  async cleanupUnclaimedAndExports(actor: AuthUser): Promise<StorageMutationResult> {
    const fileIds = await this.usageRegistry.runCleanup('unclaimed-and-exports');
    return this.purgeSafeIds(fileIds, actor);
  }

  /** Уборка устаревшего кэша картинок превью ссылок. */
  async cleanupStaleAvatarsAndPreviews(actor: AuthUser): Promise<StorageMutationResult> {
    const fileIds = await this.usageRegistry.runCleanup('stale-avatars-and-previews');
    return this.purgeSafeIds(fileIds, actor);
  }

  /** Шаг 1 сверки физического бакета SILO. */
  scanS3Orphans(): Promise<StorageS3ScanResult> {
    return this.s3Orphans.scan();
  }

  /** Шаг 2 сверки: удаление подтверждённых сирот бакета SILO. */
  purgeS3Orphans(): Promise<StorageMutationResult> {
    return this.s3Orphans.purgeOrphans();
  }

  /**
   * Атомарная проверка перед физическим удалением под `FOR UPDATE` (#1709):
   * разворачивает `derivedFrom` и разрешает удаление СТРОГО при отсутствии живых
   * привязок (`!rec` / `source === 'orphan'` / `deletedContextOnly === true`),
   * защищая живые и разделяемые файлы от случайного удаления.
   */
  private async purgeSafeIds(
    fileIds: readonly string[],
    actor: AuthUser,
  ): Promise<StorageMutationResult> {
    if (fileIds.length === 0) return { affectedCount: 0, freedBytes: 0 };
    const scope = storageVisibilityScopeFor(actor);
    const uniqueIds = [...new Set(fileIds)];
    let affectedCount = 0;
    let freedBytes = 0;
    // Чанкуем удаление по 200 ID, чтобы не выходить за 10-секундный таймаут транзакции (#1709).
    for (let i = 0; i < uniqueIds.length; i += 200) {
      const chunk = uniqueIds.slice(i, i + 200);
      const res = await this.storage.purgePermanently(chunk, actor.id, {
        reportExcludeConfidential: true,
        isConfidentialRootIds: (tx, rootIds) =>
          findHiddenRootIds(tx, this.usageRegistry, rootIds, scope, tx),
        beforeMutate: async (tx, lockedIds) => {
          const fresh = await inspectRootIdsWithDerived(tx, this.usageRegistry, lockedIds, tx);
          return lockedIds.filter((id) => {
            const rec = fresh.get(id);
            if (!rec) return true;
            if (rec.locked || isUsageHiddenFromScope(rec, scope)) return false;
            return rec.source === 'orphan' || rec.deletedContextOnly === true;
          });
        },
      });
      affectedCount += res.affectedCount;
      freedBytes += res.freedBytes;
    }
    return { affectedCount, freedBytes };
  }
}
