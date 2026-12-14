import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  ErrorCode,
  FILE_EVENTS,
  Permission,
  type AuthUser,
  type StorageCleanupSummary,
  type StorageFilesQuery,
  type StorageFilesResponse,
  type StorageMutationResult,
  type StorageNotifyUserResponse,
  type StorageOverviewResponse,
  type StorageReindexResponse,
  type StorageS3ScanResult,
  type StorageTrashQuery,
  type StorageTrashResponse,
  type StorageUsersQuery,
  type StorageUsersResponse,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';
import { FileStorageProvider } from '../file-storage.provider.js';
import { FilesTrashRepository } from '../storage/files-trash.repository.js';
import { StorageCleanupService } from './storage-cleanup.service.js';
import { StorageIndexService } from './storage-index.service.js';
import { StorageOverviewRepository } from './storage-overview.repository.js';
import { StorageQueryRepository } from './storage-query.repository.js';
import { StorageSystemMetricsService } from './storage-system-metrics.service.js';

const NOTIFY_THROTTLE_TTL_SEC = 24 * 3600;
const NOTIFY_KEY_PREFIX = 'nodus:storage:notify:';

/**
 * Основной сервис вкладки «Настройки портала → Хранилище» (#1238):
 * - официальные письма (`LetterAttachment`) никогда не удаляются (`409 STORAGE_FILE_PROTECTED`),
 *   проверка выполняется внутри той же `FOR UPDATE`-транзакции (0% TOCTOU);
 * - конфиденциальные файлы скрыты во всех срезах и защищены от мутаций без `correspondence.view_confidential`;
 * - уведомления сотруднику троттлятся (1 раз в 24 ч → `429 STORAGE_NOTIFY_RATE_LIMITED`).
 */
@Injectable()
export class StorageAdminService {
  private readonly notifyMemoryThrottle = new Map<string, number>();

  constructor(
    private readonly overviewRepo: StorageOverviewRepository,
    private readonly queryRepo: StorageQueryRepository,
    private readonly cleanupService: StorageCleanupService,
    private readonly indexService: StorageIndexService,
    private readonly metrics: StorageSystemMetricsService,
    private readonly storage: FileStorageProvider,
    private readonly trashRepo: FilesTrashRepository,
    private readonly usageRegistry: StorageUsageRegistry,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  private canViewConfidential(actor: AuthUser): boolean {
    return actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
  }

  /** Сводка диска, SILO, БД PostgreSQL, бэкапа и 3 графиков. */
  async overview(): Promise<StorageOverviewResponse> {
    await this.indexService.ensureIndexPopulated();
    const [disk, database, backup, agg, cleanup] = await Promise.all([
      this.metrics.readDiskStats(),
      this.metrics.readDatabaseStats(),
      this.metrics.readBackupStatus(),
      this.overviewRepo.readOverviewAggregates(),
      this.cleanupService.summary(),
    ]);

    const unusedBytes =
      cleanup.oldVersions.bytes +
      cleanup.unclaimedAndExports.bytes +
      cleanup.staleAvatarsAndPreviews.bytes +
      (cleanup.s3Orphans?.orphanBytes ?? 0);
    const logicalBytes =
      agg.activeBytes + agg.versionsBytes + agg.derivativesBytes + agg.trashBytes;
    const totalBytes = agg.physicalTotalBytes;
    const savedBytes = Math.max(0, logicalBytes - totalBytes);
    const savedPercent =
      logicalBytes > 0 ? Number(((savedBytes / logicalBytes) * 100).toFixed(1)) : 0;

    return {
      disk,
      silo: {
        totalBytes,
        logicalBytes,
        savedBytes,
        savedPercent,
        uniqueBlobsCount: agg.uniqueBlobsCount,
        reclaimableTrashBytes: agg.reclaimableTrashBytes,
        activeBytes: agg.activeBytes,
        versionsBytes: agg.versionsBytes,
        derivativesBytes: agg.derivativesBytes,
        trashBytes: agg.trashBytes,
        unusedBytes,
        activeCount: agg.activeCount,
        trashCount: agg.trashCount,
        oldVersionsCount: cleanup.oldVersions.count,
      },
      database,
      backup,
      bySource: agg.bySource,
      byCategory: agg.byCategory,
      monthlyGrowth: agg.monthlyGrowth,
      topUsers: agg.topUsers,
      indexedAt: agg.indexedAt,
    };
  }

  async listUsers(query: StorageUsersQuery, actor: AuthUser): Promise<StorageUsersResponse> {
    await this.indexService.ensureIndexPopulated();
    return this.overviewRepo.listUsers(query, this.canViewConfidential(actor));
  }

  async listFiles(query: StorageFilesQuery, actor: AuthUser): Promise<StorageFilesResponse> {
    await this.indexService.ensureIndexPopulated();
    return this.queryRepo.listFiles(query, this.canViewConfidential(actor));
  }

  async listTrash(query: StorageTrashQuery, actor: AuthUser): Promise<StorageTrashResponse> {
    const canView = this.canViewConfidential(actor);
    if (!canView) {
      // Доиндексируем свежие файлы корзины до fail-closed фильтрации.
      await this.indexService.indexUnindexedTrashFiles();
    }
    return this.queryRepo.listTrash(query, canView);
  }

  /** Перемещение файлов в 30-дневную корзину с must-be-fresh проверкой под `FOR UPDATE`. */
  async trashFiles(fileIds: string[], actor: AuthUser): Promise<StorageMutationResult> {
    const res = await this.storage.trash(fileIds, {
      deletedBy: actor.id,
      reason: 'admin_cleanup',
      beforeMutate: (tx, lockedIds) => this.assertCanMutateFiles(lockedIds, actor, tx),
    });
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }

  /** Восстановление файлов из 30-дневной корзины с проверкой конфиденциальности под `FOR UPDATE`. */
  async restoreFiles(fileIds: string[], actor: AuthUser): Promise<StorageMutationResult> {
    const res = await this.storage.restore(fileIds, actor.id, {
      beforeMutate: (tx, lockedIds) => this.assertCanViewConfidentialFiles(lockedIds, actor, tx),
    });
    return { affectedCount: res.affectedCount, freedBytes: res.restoredBytes };
  }

  /** Физическое удаление выбранных файлов из корзины (`onlyTrashed: true`, проверка под `FOR UPDATE`). */
  async purgeFiles(fileIds: string[], actor: AuthUser): Promise<StorageMutationResult> {
    const res = await this.storage.purgePermanently(fileIds, actor.id, {
      onlyTrashed: true,
      beforeMutate: async (tx, lockedIds) => {
        await this.assertCanMutateFiles(lockedIds, actor, tx);
        return lockedIds;
      },
    });
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }

  /**
   * Полная очистка всей 30-дневной корзины пачками в единой транзакции на батч:
   * держит `FOR UPDATE SKIP LOCKED` до удаления (исключает гонку с `restore`),
   * пропускает официальные письма и недоступные конфиденциальные файлы через `skippedIds`.
   */
  async emptyTrash(actor: AuthUser): Promise<StorageMutationResult> {
    const canViewConf = this.canViewConfidential(actor);
    let affectedCount = 0;
    let freedBytes = 0;
    const skippedIds: string[] = [];

    for (let i = 0; i < 50; i++) {
      const batchResult = await this.txRunner.run(async (tx) => {
        const batch = await this.trashRepo.lockAllTrashBatch(tx, 200, skippedIds);
        if (batch.length === 0) return null;

        const usages = await this.usageRegistry.inspectFileIds(batch, tx);
        const safeIds: string[] = [];
        for (const id of batch) {
          const rec = usages.get(id);
          if (rec?.locked || (rec?.confidential && !canViewConf)) {
            skippedIds.push(id);
          } else {
            safeIds.push(id);
          }
        }
        if (safeIds.length === 0) {
          return {
            deletingBlobs: [],
            legacyKeys: [],
            deletedIds: [],
            allDeletedIds: [],
            freedBytes: 0,
            fetched: batch.length,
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
            { fileIds: collected.deletedIds, purgedBy: actor.id },
            { actorId: actor.id, aggregateType: 'file', aggregateId: collected.deletedIds[0] },
          );
          await this.eventBus.emit(
            tx,
            FILE_EVENTS.TEXT_PURGED,
            { fileIds: collected.allDeletedIds },
            { actorId: actor.id, aggregateType: 'file', aggregateId: collected.deletedIds[0] },
          );
        }
        return { ...collected, fetched: batch.length };
      });

      if (!batchResult) break;
      if (batchResult.allDeletedIds.length > 0) {
        this.trashRepo.invalidateMetaCache(batchResult.allDeletedIds);
      }
      await this.storage.finalizeDeletingBlobs(batchResult.deletingBlobs, batchResult.legacyKeys);
      affectedCount += batchResult.deletedIds.length;
      freedBytes += batchResult.freedBytes;
      if (batchResult.fetched < 200) break;
    }
    return { affectedCount, freedBytes };
  }

  cleanupSummary(): Promise<StorageCleanupSummary> {
    return this.cleanupService.summary();
  }

  pruneOldVersions(): Promise<StorageMutationResult> {
    return this.cleanupService.pruneOldVersions();
  }

  cleanupUnclaimedAndExports(actor: AuthUser): Promise<StorageMutationResult> {
    return this.cleanupService.cleanupUnclaimedAndExports(actor);
  }

  cleanupStaleAvatarsAndPreviews(actor: AuthUser): Promise<StorageMutationResult> {
    return this.cleanupService.cleanupStaleAvatarsAndPreviews(actor);
  }

  scanS3Orphans(): Promise<StorageS3ScanResult> {
    return this.cleanupService.scanS3Orphans();
  }

  purgeS3Orphans(): Promise<StorageMutationResult> {
    return this.cleanupService.purgeS3Orphans();
  }

  reindex(): Promise<StorageReindexResponse> {
    return this.indexService.reindexAll();
  }

  /** Мягкое уведомление сотруднику о крупном объёме файлов (троттлинг 24 ч → 429). */
  async notifyUser(
    userId: string,
    note: string | undefined,
    actor: AuthUser,
  ): Promise<StorageNotifyUserResponse> {
    const refs = await this.userProfiles.findRefs([userId]);
    if (refs.length === 0) throw DomainException.notFound('User not found');

    const throttleKey = `${NOTIFY_KEY_PREFIX}${userId}`;
    if (this.redis) {
      const ok = await this.redis.set(throttleKey, actor.id, 'EX', NOTIFY_THROTTLE_TTL_SEC, 'NX');
      if (ok !== 'OK') {
        throw new DomainException(
          ErrorCode.STORAGE_NOTIFY_RATE_LIMITED,
          'User was already notified within the last 24 hours',
          undefined,
          429,
        );
      }
    } else {
      const prev = this.notifyMemoryThrottle.get(userId) ?? 0;
      if (Date.now() - prev < NOTIFY_THROTTLE_TTL_SEC * 1000) {
        throw new DomainException(
          ErrorCode.STORAGE_NOTIFY_RATE_LIMITED,
          'User was already notified within the last 24 hours',
          undefined,
          429,
        );
      }
      this.notifyMemoryThrottle.set(userId, Date.now());
    }

    const totals = await this.overviewRepo.readUserTotals(userId);
    await this.txRunner.run(async (tx) => {
      await this.eventBus.emit(
        tx,
        FILE_EVENTS.STORAGE_NOTICE,
        {
          targetUserId: userId,
          actorId: actor.id,
          usedBytes: totals.totalBytes,
          directBytes: totals.directBytes,
          note: note?.trim() || undefined,
        },
        { actorId: actor.id, aggregateType: 'user', aggregateId: userId },
      );
    });
    return { sent: true };
  }

  /** Must-be-fresh проверка защиты официальных писем (409) и конфиденциальности (403) внутри `tx`. */
  private async assertCanMutateFiles(
    fileIds: readonly string[],
    actor: AuthUser,
    tx?: TransactionClient,
  ): Promise<void> {
    const usages = await this.usageRegistry.inspectFileIds(fileIds, tx);
    const protectedIds: string[] = [];
    for (const [id, rec] of usages) {
      if (rec.locked) protectedIds.push(id);
      if (rec.confidential && !this.canViewConfidential(actor)) {
        throw DomainException.forbidden('Confidential files cannot be modified');
      }
    }
    if (protectedIds.length > 0) {
      throw new DomainException(
        ErrorCode.STORAGE_FILE_PROTECTED,
        'Official correspondence files are protected from deletion',
        { protectedIds },
        409,
      );
    }
  }

  /** Проверка права `correspondence.view_confidential` при восстановлении из корзины. */
  private async assertCanViewConfidentialFiles(
    fileIds: readonly string[],
    actor: AuthUser,
    tx?: TransactionClient,
  ): Promise<void> {
    if (this.canViewConfidential(actor)) return;
    const usages = await this.usageRegistry.inspectFileIds(fileIds, tx);
    for (const rec of usages.values()) {
      if (rec.confidential) {
        throw DomainException.forbidden('Confidential files cannot be modified');
      }
    }
  }
}
