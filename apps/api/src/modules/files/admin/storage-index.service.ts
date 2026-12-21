import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { StorageFileUsageRecord } from '../../../core/ports/storage-usage.port.js';
import {
  mergeStorageUsage,
  StorageUsageRegistry,
} from '../../../core/ports/storage-usage.registry.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';
import { acquireRedisLock, releaseRedisLock, startRedisLockHeartbeat } from './redis-lock.util.js';
import { classifyFileCategory } from './storage-category.util.js';
import { StorageIndexRepository, type RootFileAggRow } from './storage-index.repository.js';

const REINDEX_LOCK_KEY = 'nodus:storage:reindex-lock';
const REINDEX_LOCK_TTL_MS = 120_000;
const REINDEX_PAGE_SIZE = 2_000;
const UPSERT_CHUNK = 500;

/** Пробрасывает принадлежность дочерних WebP-дериватов (аватары) на корневые `fileId`. */
function normalizeUsageToRoots(
  rawUsage: Map<string, StorageFileUsageRecord>,
  derivedToRoot: Map<string, string>,
): Map<string, StorageFileUsageRecord> {
  const byRoot = new Map<string, StorageFileUsageRecord>();
  for (const [id, rec] of rawUsage) {
    const rootId = derivedToRoot.get(id) ?? id;
    byRoot.set(rootId, mergeStorageUsage(byRoot.get(rootId), { ...rec, fileId: rootId }));
  }
  return byRoot;
}

/**
 * Сервис сборки проекции `file_usage_index` (#1238, #1709):
 * опрашивает всех контрибьюторов `StorageUsageRegistry`, пробрасывает дериваты
 * (аватары WebP) на корневые файлы и обновляет проекцию keyset-батчами под локом с heartbeat.
 */
@Injectable()
export class StorageIndexService {
  constructor(
    private readonly repo: StorageIndexRepository,
    private readonly usageRegistry: StorageUsageRegistry,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  /** Ленивая первичная индексация, если в БД есть файлы, а индекс ещё пуст. */
  async ensureIndexPopulated(): Promise<void> {
    const { indexCount, filesCount } = await this.repo.countIndexAndRootFiles();
    if (filesCount > 0 && indexCount === 0) {
      await this.reindexAll({ silentIfBusy: true });
    }
  }

  /**
   * Точечно доиндексирует ещё не попавшие в `file_usage_index` файлы корзины,
   * чтобы fail-closed фильтр `listTrash` всегда видел свежие файлы всех доменов.
   */
  async indexUnindexedTrashFiles(): Promise<void> {
    const missingIds = await this.repo.findUnindexedTrashedRootIds(500);
    if (missingIds.length === 0) return;
    await this.reindexFileIds(missingIds);
  }

  /**
   * Точечная переиндексация заданных корневых `fileIds` (используется подписчиками
   * смены приватности писем, проектов, задач, отчётов и БЗ, #1709).
   */
  async reindexFileIds(fileIds: readonly string[]): Promise<number> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return 0;
    let updated = 0;
    const now = new Date();
    for (let i = 0; i < unique.length; i += UPSERT_CHUNK) {
      const chunkIds = unique.slice(i, i + UPSERT_CHUNK);
      const [rootFiles, derivedToRoot] = await Promise.all([
        this.repo.loadRootFilesWithAggregates(chunkIds),
        this.repo.loadDerivedToRootMap(chunkIds),
      ]);
      if (rootFiles.length === 0) continue;
      const inspectIds = [...rootFiles.map((f) => f.id), ...derivedToRoot.keys()];
      const rawUsage = await this.usageRegistry.inspectFileIds(inspectIds);
      const usageMap = normalizeUsageToRoots(rawUsage, derivedToRoot);
      await this.writeChunks(rootFiles, usageMap, now);
      updated += rootFiles.length;
    }
    return updated;
  }

  /** Полная пересборка `file_usage_index` keyset-батчами под локом с автопродлением TTL (#1709). */
  async reindexAll(opts?: { silentIfBusy?: boolean }): Promise<{
    indexedCount: number;
    indexedAt: string;
  }> {
    const lockToken = await acquireRedisLock(this.redis, REINDEX_LOCK_KEY, REINDEX_LOCK_TTL_MS);
    if (!lockToken) {
      if (opts?.silentIfBusy) {
        return { indexedCount: 0, indexedAt: new Date().toISOString() };
      }
      throw new DomainException(
        ErrorCode.STORAGE_REINDEX_IN_PROGRESS,
        'Storage index rebuild is already in progress',
        undefined,
        409,
      );
    }
    const stopHeartbeat = startRedisLockHeartbeat(
      this.redis,
      REINDEX_LOCK_KEY,
      lockToken,
      REINDEX_LOCK_TTL_MS,
    );

    try {
      // Фиксируем момент снимка ДО `collectAll()`, чтобы новые приватные файлы,
      // созданные во время переиндексации, не попали в индекс как открытые `orphan` (#1709).
      const snapshotAt = new Date();
      const [rawUsage, derivedToRoot] = await Promise.all([
        this.usageRegistry.collectAll(),
        this.repo.loadDerivedToRootMap(),
      ]);
      const usageMap = normalizeUsageToRoots(rawUsage, derivedToRoot);
      let indexedCount = 0;
      let afterId: string | undefined;

      for (;;) {
        const page = await this.repo.loadRootFilesWithAggregates(undefined, {
          afterId,
          limit: REINDEX_PAGE_SIZE,
          createdBefore: snapshotAt,
        });
        if (page.length === 0) break;
        await this.writeChunks(page, usageMap, snapshotAt);
        indexedCount += page.length;
        afterId = page[page.length - 1]!.id;
        if (page.length < REINDEX_PAGE_SIZE) break;
      }

      await this.repo.deleteOrphanIndexRows();
      return { indexedCount, indexedAt: snapshotAt.toISOString() };
    } finally {
      stopHeartbeat();
      await releaseRedisLock(this.redis, REINDEX_LOCK_KEY, lockToken);
    }
  }

  private async writeChunks(
    rootFiles: readonly RootFileAggRow[],
    usageMap: Map<string, StorageFileUsageRecord>,
    now: Date,
  ): Promise<void> {
    for (let i = 0; i < rootFiles.length; i += UPSERT_CHUNK) {
      const chunk = rootFiles.slice(i, i + UPSERT_CHUNK);
      await this.repo.upsertRows(
        chunk.map((f) => {
          const usage = usageMap.get(f.id);
          const versionsBytes = Math.max(0, Number(f.versionsBytes) - f.size);
          const derivativesBytes = Math.max(0, Number(f.derivativesBytes));
          const totalBytes = f.size + versionsBytes + derivativesBytes;
          const privacyDomains = usage?.privacyDomains ? [...usage.privacyDomains] : [];
          const confidential = Boolean(usage?.confidential) || privacyDomains.length > 0;
          return {
            fileId: f.id,
            ownerId: f.ownerId,
            source: usage?.source ?? 'orphan',
            category: classifyFileCategory(f.name, f.mime),
            contextId: usage?.contextId ?? null,
            contextLabel: usage?.contextLabel ?? null,
            locked: usage?.locked ?? false,
            confidential,
            privacyDomains,
            versionsBytes: BigInt(versionsBytes),
            derivativesBytes: BigInt(derivativesBytes),
            totalBytes: BigInt(totalBytes),
            versionCount: Math.max(1, f.versionCount),
            indexedAt: now,
          };
        }),
      );
    }
  }
}
