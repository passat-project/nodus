import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';
import { classifyFileCategory } from './storage-category.util.js';
import { StorageIndexRepository } from './storage-index.repository.js';

const REINDEX_LOCK_KEY = 'nodus:storage:reindex-lock';
const REINDEX_LOCK_TTL_MS = 300_000;
const UPSERT_CHUNK = 500;

/**
 * Сервис сборки проекции `file_usage_index` (#1238):
 * опрашивает всех контрибьюторов `StorageUsageRegistry`, объединяет с весом
 * версий/дериватов `file_objects` и обновляет проекцию батчами под Redis-локом.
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

  /** Полная пересборка `file_usage_index` по актуальным данным всех модулей. */
  async reindexAll(opts?: { silentIfBusy?: boolean }): Promise<{
    indexedCount: number;
    indexedAt: string;
  }> {
    if (this.redis) {
      const acquired = await this.redis.set(REINDEX_LOCK_KEY, '1', 'PX', REINDEX_LOCK_TTL_MS, 'NX');
      if (acquired !== 'OK') {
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
      const [usageMap, rootFiles] = await Promise.all([
        this.usageRegistry.collectAll(),
        this.repo.loadRootFilesWithAggregates(),
      ]);

      const now = new Date();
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

      await this.repo.deleteOrphanIndexRows();
      return { indexedCount: rootFiles.length, indexedAt: now.toISOString() };
    } finally {
      if (this.redis) {
        await this.redis.del(REINDEX_LOCK_KEY).catch(() => undefined);
      }
    }
  }
}
