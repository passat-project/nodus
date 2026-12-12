import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ErrorCode, type StorageS3ScanResult } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { StorageIndexRepository } from './storage-index.repository.js';

const S3_SCAN_CACHE_KEY = 'nodus:storage:s3-scan-result';
const S3_SCAN_LOCK_KEY = 'nodus:storage:s3-scan-lock';
const S3_SCAN_CACHE_TTL_SEC = 24 * 3600;
const S3_SCAN_LOCK_TTL_MS = 300_000;
/** Безопасное окно защиты активных загрузок: объекты младше 1 часа не считаются сиротами (#1238). */
const ACTIVE_UPLOAD_GRACE_MS = 60 * 60 * 1000;
const DB_CHECK_BATCH = 1000;

interface CachedS3Scan extends StorageS3ScanResult {
  orphanKeys: Array<{ key: string; size: number }>;
}

/**
 * Двухшаговая сверка физического бакета SILO с БД (#1238):
 * 1) `scan()` — потоково перечисляет объекты через `listObjectsV2`, пропускает
 *    свежие (< 1 ч), батчами по 1000 сверяет против БД и сохраняет отчёт в Redis;
 * 2) `purgeOrphans()` — ПОВТОРНО сверяет ключи против БД (must-be-fresh перед
 *    `driver.remove`) и удаляет только подтверждённых сирот.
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
    if (this.redis) {
      const acquired = await this.redis.set(S3_SCAN_LOCK_KEY, '1', 'PX', S3_SCAN_LOCK_TTL_MS, 'NX');
      if (acquired !== 'OK') {
        throw new DomainException(
          ErrorCode.STORAGE_REINDEX_IN_PROGRESS,
          'SILO bucket scan is already in progress',
          undefined,
          409,
        );
      }
    }

    try {
      const cutoffMs = Date.now() - ACTIVE_UPLOAD_GRACE_MS;
      let scannedObjects = 0;
      const orphanKeys: Array<{ key: string; size: number }> = [];
      let batch: Array<{ key: string; size: number }> = [];

      const flushBatch = async () => {
        if (batch.length === 0) return;
        const known = await this.repo.findKnownS3Keys(batch.map((b) => b.key));
        for (const item of batch) {
          if (!known.has(item.key)) orphanKeys.push(item);
        }
        batch = [];
      };

      for await (const obj of this.driver.listObjects('')) {
        scannedObjects += 1;
        if (!obj.lastModified || obj.lastModified.getTime() > cutoffMs) continue;
        batch.push({ key: obj.key, size: obj.size });
        if (batch.length >= DB_CHECK_BATCH) {
          await flushBatch();
        }
      }
      await flushBatch();

      const orphanBytes = orphanKeys.reduce((acc, item) => acc + item.size, 0);
      const cached: CachedS3Scan = {
        scannedAt: new Date().toISOString(),
        scannedObjects,
        orphanCount: orphanKeys.length,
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
    } finally {
      if (this.redis) {
        await this.redis.del(S3_SCAN_LOCK_KEY).catch(() => undefined);
      }
    }
  }

  async purgeOrphans(): Promise<{ affectedCount: number; freedBytes: number }> {
    const cached = await this.readCache();
    if (!cached || cached.orphanKeys.length === 0) {
      return { affectedCount: 0, freedBytes: 0 };
    }

    let affectedCount = 0;
    let freedBytes = 0;

    for (let i = 0; i < cached.orphanKeys.length; i += DB_CHECK_BATCH) {
      const chunk = cached.orphanKeys.slice(i, i + DB_CHECK_BATCH);
      const known = await this.repo.findKnownS3Keys(chunk.map((c) => c.key));
      const confirmed = chunk.filter((c) => !known.has(c.key));
      if (confirmed.length === 0) continue;
      await this.driver.remove(confirmed.map((c) => c.key));
      affectedCount += confirmed.length;
      freedBytes += confirmed.reduce((acc, c) => acc + c.size, 0);
    }

    await this.writeCache({
      scannedAt: cached.scannedAt,
      scannedObjects: Math.max(0, cached.scannedObjects - affectedCount),
      orphanCount: 0,
      orphanBytes: 0,
      orphanKeys: [],
    });
    return { affectedCount, freedBytes };
  }

  private async readCache(): Promise<CachedS3Scan | null> {
    if (!this.redis) return this.memoryFallback;
    const raw = await this.redis.get(S3_SCAN_CACHE_KEY);
    if (!raw) return null;
    try {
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
    await this.redis.set(S3_SCAN_CACHE_KEY, JSON.stringify(data), 'EX', S3_SCAN_CACHE_TTL_SEC);
  }
}
