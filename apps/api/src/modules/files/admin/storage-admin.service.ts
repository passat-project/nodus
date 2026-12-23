import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  FILE_EVENTS,
  type AuthUser,
  type StorageCleanupSummary,
  type StorageFilesQuery,
  type StorageFilesResponse,
  type StorageFileUsagesResponse,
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
import { runQueryListWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import { FileStorageProvider } from '../file-storage.provider.js';
import { FilesTrashRepository } from '../storage/files-trash.repository.js';
import { StorageCleanupService } from './storage-cleanup.service.js';
import { StorageIndexService } from './storage-index.service.js';
import { StorageOverviewRepository } from './storage-overview.repository.js';
import {
  assertCanMutateStorageFiles,
  assertStorageNotifyThrottle,
  findHiddenRootIds,
  inspectRootIdsWithDerived,
} from './storage-owners.util.js';
import {
  isUsageHiddenFromScope,
  storageVisibilityScopeFor,
  type StorageVisibilityScope,
} from './storage-privacy.util.js';
import { StorageQueryRepository } from './storage-query.repository.js';
import { buildStorageSiloStats } from './storage-silo-stats.repository.js';
import { StorageSystemMetricsService } from './storage-system-metrics.service.js';

/**
 * Основной сервис вкладки «Настройки портала → Хранилище» (#1238, #1709):
 * - официальные письма (`LetterAttachment`) никогда не удаляются (`409 STORAGE_FILE_PROTECTED`),
 *   проверка выполняется внутри той же `FOR UPDATE`-транзакции (0% TOCTOU);
 * - домены приватности (`letter_confidential`, `secret_project`, `private_task`,
 *   `personal_report`, `restricted_kb`) разделены и проверяются строго fail-closed;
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

  private visibilityScope(actor: AuthUser): StorageVisibilityScope {
    return storageVisibilityScopeFor(actor);
  }

  /** Сводка диска, SILO, БД PostgreSQL, бэкапа и 3 графиков с раздельными доменами приватности. */
  async overview(actor: AuthUser): Promise<StorageOverviewResponse> {
    await this.indexService.ensureIndexPopulated();
    const scope = this.visibilityScope(actor);
    // Ограничиваем пиковый параллелизм SQL против пула PG (max = 20): 2 последовательных этапа.
    const [disk, diskHealth, database, backup, agg] = await Promise.all([
      this.metrics.readDiskStats(),
      this.metrics.readDiskHealth(),
      this.metrics.readDatabaseStats(),
      this.metrics.readBackupStatus(),
      this.overviewRepo.readOverviewAggregates(scope),
    ]);
    const cleanup = await this.cleanupService.summary(scope);

    const unusedBytes =
      cleanup.oldVersions.bytes +
      cleanup.unclaimedAndExports.bytes +
      cleanup.staleAvatarsAndPreviews.bytes +
      (cleanup.s3Orphans?.orphanBytes ?? 0);

    return {
      disk,
      diskHealth,
      silo: buildStorageSiloStats(agg, cleanup.oldVersions.count, unusedBytes),
      database,
      backup,
      bySource: agg.bySource,
      byCategory: agg.byCategory,
      monthlyGrowth: agg.monthlyGrowth,
      topUsers: agg.topUsers,
      indexedAt: agg.indexedAt,
    };
  }

  /** Список пользователей хранилища с автосменой раскладки при пустом поиске (#1807). */
  async listUsers(query: StorageUsersQuery, actor: AuthUser): Promise<StorageUsersResponse> {
    await this.indexService.ensureIndexPopulated();
    return runQueryListWithLayoutFallback(query, (q) =>
      this.overviewRepo.listUsers(q, this.visibilityScope(actor)),
    );
  }

  /** Список файлов хранилища с автосменой раскладки при пустом поиске (#1807). */
  async listFiles(query: StorageFilesQuery, actor: AuthUser): Promise<StorageFilesResponse> {
    await this.indexService.ensureIndexPopulated();
    return runQueryListWithLayoutFallback(query, (q) =>
      this.queryRepo.listFiles(q, this.visibilityScope(actor)),
    );
  }

  /** Список всех видимых активных мест использования физического файла (#1504). */
  async listFileUsages(fileId: string, actor: AuthUser): Promise<StorageFileUsagesResponse> {
    await this.indexService.ensureIndexPopulated();
    return this.queryRepo.listFileUsages(fileId, this.visibilityScope(actor));
  }

  /** Список корзины с автосменой раскладки при пустом поиске (#1807). */
  async listTrash(query: StorageTrashQuery, actor: AuthUser): Promise<StorageTrashResponse> {
    // Всегда доиндексируем свежие файлы корзины до fail-closed фильтрации по доменам приватности (#1709).
    await this.indexService.indexUnindexedTrashFiles();
    return runQueryListWithLayoutFallback(query, (q) =>
      this.queryRepo.listTrash(q, this.visibilityScope(actor)),
    );
  }

  /** Перемещение файлов в 30-дневную корзину с must-be-fresh проверкой под `FOR UPDATE`. */
  async trashFiles(
    fileIds: string[],
    actor: AuthUser,
    includeAllCopies = false,
  ): Promise<StorageMutationResult> {
    const scope = this.visibilityScope(actor);
    const targetIds = includeAllCopies
      ? await this.queryRepo.expandGroupFileIds(fileIds, false, scope)
      : fileIds;
    const res = await this.storage.trash(targetIds, {
      deletedBy: actor.id,
      reason: 'admin_cleanup',
      beforeMutate: (tx, lockedIds) => this.assertCanMutateFiles(tx, lockedIds, scope),
    });
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }

  /** Восстановление файлов из 30-дневной корзины с проверкой доменов приватности под `FOR UPDATE`. */
  async restoreFiles(
    fileIds: string[],
    actor: AuthUser,
    includeAllCopies = false,
  ): Promise<StorageMutationResult> {
    const scope = this.visibilityScope(actor);
    const targetIds = includeAllCopies
      ? await this.queryRepo.expandGroupFileIds(fileIds, true, scope)
      : fileIds;
    const res = await this.storage.restore(targetIds, actor.id, {
      beforeMutate: async (tx, lockedIds) => {
        if ((await findHiddenRootIds(tx, this.usageRegistry, lockedIds, scope, tx)).size > 0) {
          throw DomainException.forbidden('Confidential files cannot be modified');
        }
      },
    });
    return { affectedCount: res.affectedCount, freedBytes: res.restoredBytes };
  }

  /** Физическое удаление выбранных файлов из корзины (`onlyTrashed: true`, проверка под `FOR UPDATE`). */
  async purgeFiles(
    fileIds: string[],
    actor: AuthUser,
    includeAllCopies = false,
  ): Promise<StorageMutationResult> {
    const scope = this.visibilityScope(actor);
    const targetIds = includeAllCopies
      ? await this.queryRepo.expandGroupFileIds(fileIds, true, scope)
      : fileIds;
    const res = await this.storage.purgePermanently(targetIds, actor.id, {
      onlyTrashed: true,
      reportExcludeConfidential: true,
      isConfidentialRootIds: (tx, ids) => findHiddenRootIds(tx, this.usageRegistry, ids, scope, tx),
      beforeMutate: async (tx, lockedIds) => {
        await this.assertCanMutateFiles(tx, lockedIds, scope);
        return lockedIds;
      },
    });
    return { affectedCount: res.affectedCount, freedBytes: res.freedBytes };
  }

  /**
   * Полная очистка всей 30-дневной корзины пачками в единой транзакции на батч:
   * держит `FOR UPDATE SKIP LOCKED` до удаления (исключает гонку с `restore`),
   * разворачивает `derivedFrom` и пропускает официальные письма и скрытые домены.
   */
  async emptyTrash(actor: AuthUser): Promise<StorageMutationResult> {
    const scope = this.visibilityScope(actor);
    let affectedCount = 0;
    let freedBytes = 0;
    const skippedIds: string[] = [];

    for (let i = 0; i < 50; i++) {
      const batchResult = await this.txRunner.run(async (tx) => {
        const batch = await this.trashRepo.lockAllTrashBatch(tx, 200, skippedIds);
        if (batch.length === 0) return null;

        const usages = await inspectRootIdsWithDerived(tx, this.usageRegistry, batch, tx);
        const safeIds: string[] = [];
        for (const id of batch) {
          const rec = usages.get(id);
          if (rec?.locked || isUsageHiddenFromScope(rec, scope)) {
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
          reportExcludeConfidential: true,
          isConfidentialRootIds: (rootIds) =>
            findHiddenRootIds(tx, this.usageRegistry, rootIds, scope, tx),
        });
        if (collected.deletedIds.length > 0) {
          await this.eventBus.emit(
            tx,
            FILE_EVENTS.PURGED,
            { fileIds: collected.deletedIds, actorId: actor.id, freedBytes: collected.freedBytes },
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

  cleanupSummary(actor: AuthUser): Promise<StorageCleanupSummary> {
    return this.cleanupService.summary(this.visibilityScope(actor));
  }
  pruneOldVersions(actor: AuthUser): Promise<StorageMutationResult> {
    return this.cleanupService.pruneOldVersions(this.visibilityScope(actor));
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

    await assertStorageNotifyThrottle(userId, actor.id, this.redis, this.notifyMemoryThrottle);

    const totals = await this.overviewRepo.readUserTotals(userId, this.visibilityScope(actor));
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

  /** Must-be-fresh проверка защиты официальных писем (409) и доменов приватности (403) внутри `tx`. */
  private assertCanMutateFiles(
    tx: TransactionClient,
    fileIds: readonly string[],
    scope: StorageVisibilityScope,
  ): Promise<void> {
    return assertCanMutateStorageFiles(tx, this.usageRegistry, fileIds, scope, tx);
  }
}
