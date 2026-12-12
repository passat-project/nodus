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
  type StorageOverviewResponse,
  type StorageS3ScanResult,
  type StorageTrashQuery,
  type StorageTrashResponse,
  type StorageUsersQuery,
  type StorageUsersResponse,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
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
 * - официальные письма (`LetterAttachment`) никогда не удаляются (`409 STORAGE_FILE_PROTECTED`);
 * - конфиденциальные письма скрыты от админа без `correspondence.view_confidential`;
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
    const totalBytes = agg.activeBytes + agg.versionsBytes + agg.derivativesBytes + agg.trashBytes;

    return {
      disk,
      silo: {
        totalBytes,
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

  async listUsers(query: StorageUsersQuery): Promise<StorageUsersResponse> {
    await this.indexService.ensureIndexPopulated();
    return this.overviewRepo.listUsers(query);
  }

  async listFiles(query: StorageFilesQuery, actor: AuthUser): Promise<StorageFilesResponse> {
    await this.indexService.ensureIndexPopulated();
    return this.queryRepo.listFiles(query, this.canViewConfidential(actor));
  }

  async listTrash(query: StorageTrashQuery, actor: AuthUser): Promise<StorageTrashResponse> {
    return this.queryRepo.listTrash(query, this.canViewConfidential(actor));
  }

  /** Перемещение файлов в 30-дневную корзину с must-be-fresh проверкой замка и прав. */
  async trashFiles(fileIds: string[], actor: AuthUser): Promise<StorageMutationResult> {
    await this.assertCanMutateFiles(fileIds, actor);
    const res = await this.storage.trash(fileIds, {
      deletedBy: actor.id,
      reason: 'admin_cleanup',
    });
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }

  /** Восстановление файлов (и их `derivedFrom`-миниатюр) из 30-дневной корзины. */
  async restoreFiles(fileIds: string[], actor: AuthUser): Promise<StorageMutationResult> {
    const res = await this.storage.restore(fileIds, actor.id);
    return { affectedCount: res.affectedCount, freedBytes: res.restoredBytes };
  }

  /** Физическое удаление выбранных файлов из корзины (SILO + БД). */
  async purgeFiles(fileIds: string[], actor: AuthUser): Promise<StorageMutationResult> {
    await this.assertCanMutateFiles(fileIds, actor);
    const res = await this.storage.purgePermanently(fileIds, actor.id);
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }

  /** Полная очистка всей 30-дневной корзины пачками для немедленного освобождения SSD. */
  async emptyTrash(actor: AuthUser): Promise<StorageMutationResult> {
    let affectedCount = 0;
    let freedBytes = 0;
    for (let i = 0; i < 50; i++) {
      const batch = await this.txRunner.run((tx) => this.trashRepo.lockAllTrashBatch(tx, 200));
      if (batch.length === 0) break;
      const usages = await this.usageRegistry.inspectFileIds(batch);
      const safeIds = batch.filter((id) => !usages.get(id)?.locked);
      if (safeIds.length === 0) break;
      const res = await this.storage.purgePermanently(safeIds, actor.id);
      affectedCount += res.affectedCount;
      freedBytes += res.freedBytes;
      if (batch.length < 200) break;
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

  reindex(): Promise<{ indexedCount: number; indexedAt: string }> {
    return this.indexService.reindexAll();
  }

  /** Мягкое уведомление сотруднику о крупном объёме файлов (троттлинг 24 ч → 429). */
  async notifyUser(
    userId: string,
    note: string | undefined,
    actor: AuthUser,
  ): Promise<{ sent: true }> {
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

    const userStats = await this.overviewRepo.listUsers({ limit: 100, sort: 'totalBytes:desc' });
    const row = userStats.items.find((u) => u.userId === userId);
    await this.txRunner.run(async (tx) => {
      await this.eventBus.emit(
        tx,
        FILE_EVENTS.STORAGE_NOTICE,
        {
          targetUserId: userId,
          actorId: actor.id,
          usedBytes: row?.totalBytes ?? 0,
          directBytes: row?.directBytes ?? 0,
          note: note?.trim() || undefined,
        },
        { actorId: actor.id, aggregateType: 'user', aggregateId: userId },
      );
    });
    return { sent: true };
  }

  /** Must-be-fresh проверка защиты официальных писем (409) и конфиденциальности (403). */
  private async assertCanMutateFiles(fileIds: readonly string[], actor: AuthUser): Promise<void> {
    const usages = await this.usageRegistry.inspectFileIds(fileIds);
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
}
