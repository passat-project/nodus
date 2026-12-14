import { Injectable } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type StorageCleanupSummary,
  type StorageMutationResult,
  type StorageS3ScanResult,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import { FileStorageProvider } from '../file-storage.provider.js';
import {
  FilesVersionsPruneRepository,
  PRUNE_VERSIONS_BATCH_LIMIT,
} from '../storage/files-versions-prune.repository.js';

/** Максимум батчей прореживания промежуточных версий за один HTTP-вызов. */
const MAX_PRUNE_VERSION_BATCHES = 50;
import { StorageIndexService } from './storage-index.service.js';
import { StorageOverviewRepository } from './storage-overview.repository.js';
import { findConfidentialRootIds } from './storage-owners.util.js';
import { StorageS3OrphansService } from './storage-s3-orphans.service.js';

/**
 * Сервис безопасной 1-кликовой уборки раздела «Хранилище → Уборка» (#1238):
 * промежуточные версии ONLYOFFICE, брошенные загрузки (>48 ч) + старые выгрузки CSV,
 * устаревший кэш картинок `LinkPreview` и двухшаговая сверка бакета SILO.
 * Выделен из `StorageAdminService` по I5 (≤ 300 строк).
 */
@Injectable()
export class StorageCleanupService {
  constructor(
    private readonly overviewRepo: StorageOverviewRepository,
    private readonly versionsPrune: FilesVersionsPruneRepository,
    private readonly s3Orphans: StorageS3OrphansService,
    private readonly indexService: StorageIndexService,
    private readonly storage: FileStorageProvider,
    private readonly usageRegistry: StorageUsageRegistry,
    private readonly txRunner: TransactionRunner,
  ) {}

  /** Сводка кандидатов безопасной 1-кликовой уборки (с учётом видимости `canViewConfidential`). */
  async summary(canViewConfidential = true): Promise<StorageCleanupSummary> {
    const oldVersions = await this.versionsPrune.summarizeOldVersions(canViewConfidential);
    const [candidates, s3Orphans] = await Promise.all([
      this.usageRegistry.collectCleanupCandidates(),
      this.s3Orphans.getLastScanSummary(),
    ]);
    let unclaimedIds = candidates.unclaimedAndExports;
    let staleIds = candidates.staleAvatarsAndPreviews;
    if (!canViewConfidential) {
      // Must-be-fresh отсев конфиденциальных кандидатов без скрытия свежих открытых unclaimed.
      const allIds = [...new Set([...unclaimedIds, ...staleIds])];
      if (allIds.length > 0) {
        const confSet = await findConfidentialRootIds(this.usageRegistry, allIds);
        unclaimedIds = unclaimedIds.filter((id) => !confSet.has(id));
        staleIds = staleIds.filter((id) => !confSet.has(id));
      }
    }
    const [unclaimedAndExports, staleAvatarsAndPreviews] = await Promise.all([
      this.overviewRepo.sumReclaimableBytesByFileIds(unclaimedIds, canViewConfidential),
      this.overviewRepo.sumReclaimableBytesByFileIds(staleIds, canViewConfidential),
    ]);
    return {
      oldVersions,
      unclaimedAndExports,
      staleAvatarsAndPreviews,
      s3Orphans,
    };
  }

  /** Батчевая уборка промежуточных версий ONLYOFFICE (LIMIT 200 на tx, must-be-fresh защита confidential). */
  async pruneOldVersions(canViewConfidential = true): Promise<StorageMutationResult> {
    let affectedCount = 0;
    let freedBytes = 0;
    const skippedIds: string[] = [];
    for (let batch = 0; batch < MAX_PRUNE_VERSION_BATCHES; batch++) {
      const res = await this.txRunner.run((tx) =>
        this.versionsPrune.pruneOldVersionsInTx(tx, {
          batchLimit: PRUNE_VERSIONS_BATCH_LIMIT,
          reportExcludeConfidential: !canViewConfidential,
          skipIds: skippedIds,
          beforePrune: !canViewConfidential
            ? async (lockedIds) => {
                const confSet = await findConfidentialRootIds(this.usageRegistry, lockedIds, tx);
                const safe: string[] = [];
                for (const id of lockedIds) {
                  if (confSet.has(id)) skippedIds.push(id);
                  else safe.push(id);
                }
                return safe;
              }
            : undefined,
          isConfidentialRootIds: !canViewConfidential
            ? (rootIds) => findConfidentialRootIds(this.usageRegistry, rootIds, tx)
            : undefined,
        }),
      );
      if (res.fetchedRoots === 0) break;
      await this.storage.finalizeDeletingBlobs(res.deletingBlobs, res.legacyKeys);
      affectedCount += res.affectedCount;
      freedBytes += res.freedBytes;
      if (res.fetchedRoots < PRUNE_VERSIONS_BATCH_LIMIT) break;
    }
    if (affectedCount > 0) {
      await this.indexService.reindexAll({ silentIfBusy: true });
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

  /** Must-be-fresh проверка перед физическим удалением: защищает официальные письма и анти-оракул. */
  private async purgeSafeIds(
    fileIds: readonly string[],
    actor: AuthUser,
  ): Promise<StorageMutationResult> {
    if (fileIds.length === 0) return { affectedCount: 0, freedBytes: 0 };
    const canViewConf = actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
    const fresh = await this.usageRegistry.inspectFileIds(fileIds);
    const safeIds = fileIds.filter((id) => {
      const rec = fresh.get(id);
      return !rec?.locked && (canViewConf || !rec?.confidential);
    });
    if (safeIds.length === 0) return { affectedCount: 0, freedBytes: 0 };
    const res = await this.storage.purgePermanently(safeIds, actor.id, {
      reportExcludeConfidential: !canViewConf,
      isConfidentialRootIds: !canViewConf
        ? (tx, rootIds) => findConfidentialRootIds(this.usageRegistry, rootIds, tx)
        : undefined,
    });
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }
}
