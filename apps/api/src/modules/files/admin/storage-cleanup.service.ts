import { Injectable } from '@nestjs/common';
import type {
  AuthUser,
  StorageCleanupSummary,
  StorageMutationResult,
  StorageS3ScanResult,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import { FileStorageProvider } from '../file-storage.provider.js';
import { FilesVersionsPruneRepository } from '../storage/files-versions-prune.repository.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { StorageIndexService } from './storage-index.service.js';
import { StorageOverviewRepository } from './storage-overview.repository.js';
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
    private readonly driver: MinioStorageDriver,
    private readonly usageRegistry: StorageUsageRegistry,
    private readonly txRunner: TransactionRunner,
  ) {}

  /** Сводка кандидатов безопасной 1-кликовой уборки. */
  async summary(): Promise<StorageCleanupSummary> {
    const [oldVersions, candidates, s3Orphans] = await Promise.all([
      this.versionsPrune.summarizeOldVersions(),
      this.usageRegistry.collectCleanupCandidates(),
      this.s3Orphans.getLastScanSummary(),
    ]);
    const [unclaimedAndExports, staleAvatarsAndPreviews] = await Promise.all([
      this.overviewRepo.sumBytesByFileIds(candidates.unclaimedAndExports),
      this.overviewRepo.sumBytesByFileIds(candidates.staleAvatarsAndPreviews),
    ]);
    return {
      oldVersions,
      unclaimedAndExports,
      staleAvatarsAndPreviews,
      s3Orphans,
    };
  }

  /** Уборка промежуточных версий ONLYOFFICE (оставляет текущую версию каждого документа). */
  async pruneOldVersions(): Promise<StorageMutationResult> {
    const res = await this.txRunner.run((tx) => this.versionsPrune.pruneOldVersionsInTx(tx));
    if (res.keys.length > 0) {
      await this.driver.remove(res.keys).catch(() => undefined);
    }
    if (res.affectedCount > 0) {
      await this.indexService.reindexAll({ silentIfBusy: true });
    }
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }

  /** Уборка брошенных непривязанных загрузок чата (>48 ч) и просроченных выгрузок CSV. */
  async cleanupUnclaimedAndExports(actor: AuthUser): Promise<StorageMutationResult> {
    const fileIds = await this.usageRegistry.runCleanup('unclaimed-and-exports');
    return this.purgeSafeIds(fileIds, actor.id);
  }

  /** Уборка устаревшего кэша картинок превью ссылок. */
  async cleanupStaleAvatarsAndPreviews(actor: AuthUser): Promise<StorageMutationResult> {
    const fileIds = await this.usageRegistry.runCleanup('stale-avatars-and-previews');
    return this.purgeSafeIds(fileIds, actor.id);
  }

  /** Шаг 1 сверки физического бакета SILO. */
  scanS3Orphans(): Promise<StorageS3ScanResult> {
    return this.s3Orphans.scan();
  }

  /** Шаг 2 сверки: удаление подтверждённых сирот бакета SILO. */
  purgeS3Orphans(): Promise<StorageMutationResult> {
    return this.s3Orphans.purgeOrphans();
  }

  /** Must-be-fresh проверка перед физическим удалением: защищает официальные письма. */
  private async purgeSafeIds(
    fileIds: readonly string[],
    actorId: string,
  ): Promise<StorageMutationResult> {
    if (fileIds.length === 0) return { affectedCount: 0, freedBytes: 0 };
    const fresh = await this.usageRegistry.inspectFileIds(fileIds);
    const safeIds = fileIds.filter((id) => !fresh.get(id)?.locked);
    if (safeIds.length === 0) return { affectedCount: 0, freedBytes: 0 };
    const res = await this.storage.purgePermanently(safeIds, actorId);
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }
}
