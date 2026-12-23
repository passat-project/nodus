import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ErrorCode, type StorageS3ScanResult } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { runRedisCommand } from '../../../core/redis/redis-command.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { acquireRedisLock, releaseRedisLock, startRedisLockHeartbeat } from './redis-lock.util.js';
import { StorageIndexRepository } from './storage-index.repository.js';

const S3_SCAN_CACHE_KEY = 'nodus:storage:s3-scan-result';
const S3_SCAN_LOCK_KEY = 'nodus:storage:s3-scan-lock';
const S3_SCAN_CACHE_TTL_SEC = 24 * 3600;
const S3_SCAN_LOCK_TTL_MS = 120_000;
/** Максимум ключей сирот в одном кэше сканирования (защита RAM/Redis, #1709). */
const MAX_CACHED_ORPHAN_KEYS = 20_000;
/** Все ключи объектов Nodus в SILO живут строго под префиксом `files/` (#1238). */
const S3_MANAGED_PREFIX = 'files/';
/** Безопасное окно защиты активных загрузок: объекты младше 1 часа не считаются сиротами (#1238). */
const ACTIVE_UPLOAD_GRACE_MS = 60 * 60 * 1000;
const DB_CHECK_BATCH = 1000;

interface CachedS3Scan extends StorageS3ScanResult {
  orphanKeys: Array<{ key: string; size: number }>;
}

/**
 * Двухшаговая сверка физического бакета SILO с БД (#1238):
 * 1) `scan()` — потоково перечисляет объекты под префиксом `files/`, пропускает
 *    свежие (< 1 ч), батчами по 1000 сверяет против БД и сохраняет отчёт в Redis;
 * 2) `purgeOrphans()` — под тем же токенным Redis-локом ПОВТОРНО сверяет ключи
 *    против БД (must-be-fresh перед `driver.remove`) и удаляет подтверждённых сирот.
 */
@Injectable()
export class StorageS3OrphansService {
  private memoryFallback: CachedS3Scan | null = null;

  constructor(
    private readonly repo: StorageIndexRepository,
    private readonly driver: MinioStorageDriver,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  async getLastScanSummary(): Promise<StorageS3ScanResult | null> {
    const cached = await this.readCache();
    if (!cached) return null;
    return {
      scannedAt: cached.scannedAt,
      scannedObjects: cached.scannedObjects,
      orphanCount: cached.orphanCount,
      orphanBytes: cached.orphanBytes,
    };
  }

  async scan(): Promise<StorageS3ScanResult> {
    return this.withScanLock(async () => {
      const cutoffMs = Date.now() - ACTIVE_UPLOAD_GRACE_MS;
      let scannedObjects = 0;
      const orphanKeys: Array<{ key: string; size: number }> = [];
      let batch: Array<{ key: string; size: number }> = [];

      let orphanCount = 0;
      let orphanBytes = 0;

      const flushBatch = async () => {
        if (batch.length === 0) return;
        const known = await this.repo.findKnownS3Keys(batch.map((b) => b.key));
        for (const item of batch) {
          if (!known.has(item.key)) {
            orphanCount += 1;
            orphanBytes += item.size;
            // Ограничиваем размер кэша в Redis/RAM; при превышении админ повторит скан после уборки пачки (#1709).
            if (orphanKeys.length < MAX_CACHED_ORPHAN_KEYS) {
              orphanKeys.push(item);
            }
          }
        }
        batch = [];
      };

      for await (const obj of this.driver.listObjects(S3_MANAGED_PREFIX)) {
        scannedObjects += 1;
        if (!obj.lastModified || obj.lastModified.getTime() > cutoffMs) continue;
        batch.push({ key: obj.key, size: obj.size });
        if (batch.length >= DB_CHECK_BATCH) {
          await flushBatch();
        }
      }
      await flushBatch();

      const cached: CachedS3Scan = {
        scannedAt: new Date().toISOString(),
        scannedObjects,
        orphanCount,
        orphanBytes,
        orphanKeys,
      };
      await this.writeCache(cached);
      return {
        scannedAt: cached.scannedAt,
        scannedObjects: cached.scannedObjects,
        orphanCount: cached.orphanCount,
        orphanBytes: cached.orphanBytes,
      };
    });
  }

  async purgeOrphans(): Promise<{ affectedCount: number; freedBytes: number }> {
    return this.withScanLock(async () => {
      const cached = await this.readCache();
      if (!cached || cached.orphanKeys.length === 0) {
        return { affectedCount: 0, freedBytes: 0 };
      }

      let affectedCount = 0;
      let freedBytes = 0;
      const remainingKeys = [...cached.orphanKeys];
      let remainingCount = cached.orphanCount;
      let remainingBytes = cached.orphanBytes;

      // Инкрементально обновляем кэш после каждого чанка, чтобы при сбое не повторять удалённое (#1709).
      while (remainingKeys.length > 0) {
        const chunk = remainingKeys.splice(0, DB_CHECK_BATCH);
        const known = await this.repo.findKnownS3Keys(chunk.map((c) => c.key));
        const confirmed = chunk.filter((c) => !known.has(c.key));
        const chunkBytes = chunk.reduce((acc, c) => acc + c.size, 0);
        if (confirmed.length > 0) {
          await this.driver.remove(confirmed.map((c) => c.key));
          affectedCount += confirmed.length;
          freedBytes += confirmed.reduce((acc, c) => acc + c.size, 0);
        }
        remainingCount = Math.max(0, remainingCount - chunk.length);
        remainingBytes = Math.max(0, remainingBytes - chunkBytes);
        await this.writeCache({
          scannedAt: cached.scannedAt,
          scannedObjects: Math.max(0, cached.scannedObjects - affectedCount),
          orphanCount: remainingCount,
          orphanBytes: remainingBytes,
          orphanKeys: remainingKeys,
        });
      }

      return { affectedCount, freedBytes };
    });
  }

  private async withScanLock<T>(fn: () => Promise<T>): Promise<T> {
    const lockToken = await acquireRedisLock(this.redis, S3_SCAN_LOCK_KEY, S3_SCAN_LOCK_TTL_MS);
    if (!lockToken) {
      throw new DomainException(
        ErrorCode.STORAGE_REINDEX_IN_PROGRESS,
        'SILO bucket scan or purge is already in progress',
        undefined,
        409,
      );
    }
    const stopHeartbeat = startRedisLockHeartbeat(
      this.redis,
      S3_SCAN_LOCK_KEY,
      lockToken,
      S3_SCAN_LOCK_TTL_MS,
    );
    try {
      return await fn();
    } finally {
      stopHeartbeat();
      await releaseRedisLock(this.redis, S3_SCAN_LOCK_KEY, lockToken);
    }
  }

  private async readCache(): Promise<CachedS3Scan | null> {
    if (!this.redis) return this.memoryFallback;
    try {
      const raw = await runRedisCommand(this.redis, () => this.redis!.get(S3_SCAN_CACHE_KEY));
      if (!raw) return null;
      return JSON.parse(raw) as CachedS3Scan;
    } catch {
      return null;
    }
  }

  private async writeCache(data: CachedS3Scan): Promise<void> {
    if (!this.redis) {
      this.memoryFallback = data;
      return;
    }
    await runRedisCommand(this.redis, () =>
      this.redis!.set(S3_SCAN_CACHE_KEY, JSON.stringify(data), 'EX', S3_SCAN_CACHE_TTL_SEC),
    );
  }
}
