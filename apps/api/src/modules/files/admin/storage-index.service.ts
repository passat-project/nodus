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
import { acquireRedisLock, releaseRedisLock } from './redis-lock.util.js';
import { classifyFileCategory } from './storage-category.util.js';
import { StorageIndexRepository, type RootFileAggRow } from './storage-index.repository.js';

const REINDEX_LOCK_KEY = 'nodus:storage:reindex-lock';
const REINDEX_LOCK_TTL_MS = 300_000;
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
 * Сервис сборки проекции `file_usage_index` (#1238):
 * опрашивает всех контрибьюторов `StorageUsageRegistry`, пробрасывает дериваты
 * (аватары WebP) на корневые файлы и обновляет проекцию батчами под токенным Redis-локом.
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
   * чтобы fail-closed фильтр `listTrash` всегда видел свежие конфиденциальные/обычные файлы.
   */
  async indexUnindexedTrashFiles(): Promise<void> {
    const missingIds = await this.repo.findUnindexedTrashedRootIds(500);
    if (missingIds.length === 0) return;
    const [rootFiles, derivedToRoot] = await Promise.all([
      this.repo.loadRootFilesWithAggregates(missingIds),
      this.repo.loadDerivedToRootMap(missingIds),
    ]);
    const inspectIds = [...missingIds, ...derivedToRoot.keys()];
    const rawUsage = await this.usageRegistry.inspectFileIds(inspectIds);
    const usageMap = normalizeUsageToRoots(rawUsage, derivedToRoot);
    await this.writeChunks(rootFiles, usageMap, new Date());
  }

  /** Полная пересборка `file_usage_index` по актуальным данным всех модулей. */
  async reindexAll(opts?: { silentIfBusy?: boolean }): Promise<{
    indexedCount: number;
    indexedAt: string;
  }> {
    let lockToken: string | null = null;
    if (this.redis) {
      lockToken = await acquireRedisLock(this.redis, REINDEX_LOCK_KEY, REINDEX_LOCK_TTL_MS);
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
    }

    try {
      const [rawUsage, rootFiles, derivedToRoot] = await Promise.all([
        this.usageRegistry.collectAll(),
        this.repo.loadRootFilesWithAggregates(),
        this.repo.loadDerivedToRootMap(),
      ]);
      const usageMap = normalizeUsageToRoots(rawUsage, derivedToRoot);
      const now = new Date();
      await this.writeChunks(rootFiles, usageMap, now);
      await this.repo.deleteOrphanIndexRows();
      return { indexedCount: rootFiles.length, indexedAt: now.toISOString() };
    } finally {
      if (this.redis && lockToken) {
        await releaseRedisLock(this.redis, REINDEX_LOCK_KEY, lockToken);
      }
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
          return {
            fileId: f.id,
            ownerId: f.ownerId,
            source: usage?.source ?? 'orphan',
            category: classifyFileCategory(f.name, f.mime),
            contextId: usage?.contextId ?? null,
            contextLabel: usage?.contextLabel ?? null,
            locked: usage?.locked ?? false,
            confidential: usage?.confidential ?? false,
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
