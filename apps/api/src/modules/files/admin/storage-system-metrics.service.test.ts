import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { StorageSystemMetricsService } from './storage-system-metrics.service.js';

describe('StorageSystemMetricsService (#1238, #1609)', () => {
  it('readDiskStats не утекает process.cwd() в mountPath при незаданном STORAGE_DISK_PATH', async () => {
    const prev = process.env.STORAGE_DISK_PATH;
    delete process.env.STORAGE_DISK_PATH;
    try {
      const metrics = new StorageSystemMetricsService({} as never);
      const disk = await metrics.readDiskStats();
      expect(disk.mountPath).toBe('');
    } finally {
      if (prev !== undefined) process.env.STORAGE_DISK_PATH = prev;
    }
  });

  it('readDiskHealth читает валидный снимок S.M.A.R.T. и fail-soft возвращает null при ошибке (#1609)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nodus-disk-health-'));
    const validPath = join(dir, 'disks-health.json');
    const brokenPath = join(dir, 'broken.json');
    const prev = process.env.STORAGE_DISKS_HEALTH_PATH;
    try {
      await writeFile(
        validPath,
        JSON.stringify({
          collectedAt: '2026-12-16T11:00:00.000Z',
          disks: [
            {
              device: 'nvme0',
              kind: 'nvme',
              label: 'NVMe',
              model: 'KINGSTON SKC3000S512G',
              capacityBytes: 512_110_190_592,
              lifePercent: 88,
              smartPassed: true,
              temperatureC: 55,
              powerOnHours: 3_771,
              dataWrittenBytes: 38_117_239_296_000,
              availableSparePercent: 100,
              mediaErrors: 0,
            },
          ],
        }),
        'utf8',
      );
      await writeFile(brokenPath, '{not-json', 'utf8');

      const metrics = new StorageSystemMetricsService({} as never);

      delete process.env.STORAGE_DISKS_HEALTH_PATH;
      expect(await metrics.readDiskHealth()).toBeNull();

      process.env.STORAGE_DISKS_HEALTH_PATH = validPath;
      const health = await metrics.readDiskHealth();
      expect(health?.disks).toHaveLength(1);
      expect(health?.disks[0]?.lifePercent).toBe(88);

      process.env.STORAGE_DISKS_HEALTH_PATH = brokenPath;
      expect(await metrics.readDiskHealth()).toBeNull();

      process.env.STORAGE_DISKS_HEALTH_PATH = join(dir, 'missing.json');
      expect(await metrics.readDiskHealth()).toBeNull();
    } finally {
      if (prev !== undefined) process.env.STORAGE_DISKS_HEALTH_PATH = prev;
      else delete process.env.STORAGE_DISKS_HEALTH_PATH;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
