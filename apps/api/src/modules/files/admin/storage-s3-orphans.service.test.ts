import { describe, expect, it, vi } from 'vitest';

import { StorageS3OrphansService } from './storage-s3-orphans.service.js';

describe('StorageS3OrphansService (#1238)', () => {
  it('пропускает свежие объекты (< 1 ч) и находит только старых сирот', async () => {
    const now = Date.now();
    const objects = [
      { key: 'files/fresh-upload', size: 5000, lastModified: new Date(now - 5 * 60_000) },
      { key: 'files/known-in-db', size: 3000, lastModified: new Date(now - 3 * 3_600_000) },
      { key: 'files/old-orphan', size: 9000, lastModified: new Date(now - 5 * 3_600_000) },
    ];
    const listSpy = vi.fn();
    const driver = {
      async *listObjects(prefix: string) {
        listSpy(prefix);
        for (const o of objects) yield o;
      },
      remove: vi.fn(async () => undefined),
    };
    const repo = {
      findKnownS3Keys: vi.fn(async () => new Set(['files/known-in-db'])),
    };

    const service = new StorageS3OrphansService(repo as never, driver as never);
    const scan = await service.scan();
    expect(listSpy).toHaveBeenCalledWith('files/');
    expect(scan.scannedObjects).toBe(3);
    expect(scan.orphanCount).toBe(1);
    expect(scan.orphanBytes).toBe(9000);
  });

  it('перед физическим удалением повторно сверяет ключи с БД (must-be-fresh)', async () => {
    const oldDate = new Date(Date.now() - 4 * 3_600_000);
    const objects = [
      { key: 'files/orphan-1', size: 1000, lastModified: oldDate },
      { key: 'files/raced-in-db', size: 2000, lastModified: oldDate },
    ];
    const driver = {
      async *listObjects() {
        for (const o of objects) yield o;
      },
      remove: vi.fn(async () => undefined),
    };
    let call = 0;
    const repo = {
      findKnownS3Keys: vi.fn(async () => {
        call += 1;
        // На scan ни одного ключа в БД нет; на purge второй ключ успел появиться в БД.
        return call === 1 ? new Set<string>() : new Set(['files/raced-in-db']);
      }),
    };

    const service = new StorageS3OrphansService(repo as never, driver as never);
    await service.scan();
    const purged = await service.purgeOrphans();
    expect(purged).toEqual({ affectedCount: 1, freedBytes: 1000 });
    expect(driver.remove).toHaveBeenCalledWith(['files/orphan-1']);
  });
});
