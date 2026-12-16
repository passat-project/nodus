import { describe, expect, it } from 'vitest';

import {
  STORAGE_BULK_MAX_IDS,
  storageDiskHealthSchema,
  storageFileIdsBodySchema,
  storageFileRowSchema,
  storageFilesQuerySchema,
  storageOverviewResponseSchema,
  storageTrashRowSchema,
} from './storage-admin.schemas.js';

const FILE_ID = '55000000-0000-4000-8000-000000000101';
const USER_ID = '55000000-0000-4000-8000-000000000001';

describe('storage-admin.schemas (#1238)', () => {
  it('storageFileRowSchema конструктивно отрезает ссылки на контент (приватность личных чатов)', () => {
    const parsed = storageFileRowSchema.parse({
      id: FILE_ID,
      name: 'video-demo.mp4',
      extension: 'mp4',
      mime: 'video/mp4',
      category: 'video',
      size: 120_000_000,
      versionsBytes: 0,
      derivativesBytes: 42_000,
      totalBytes: 120_042_000,
      versionCount: 1,
      source: 'direct_chat',
      sources: ['direct_chat'],
      contextLabel: 'Личный чат',
      owner: {
        id: USER_ID,
        displayName: 'Иванов Алексей',
        departmentName: 'Отдел ГИПов',
        avatarUrl: null,
      },
      owners: [
        {
          id: USER_ID,
          displayName: 'Иванов Алексей',
          departmentName: 'Отдел ГИПов',
          avatarUrl: null,
        },
      ],
      createdAt: '2026-12-01T10:00:00.000Z',
      locked: false,
      copyCount: 1,
      // Попытка протащить URL скачивания/превью и внутренние CAS-идентификаторы вырезается схемой.
      url: '/api/v1/files/secret/content',
      thumbnailUrl: '/api/v1/files/secret/thumb',
      pdfUrl: '/api/v1/files/secret/derivative/pdf',
      sha256: 'a'.repeat(64),
      blobId: FILE_ID,
    });

    expect('url' in parsed).toBe(false);
    expect('thumbnailUrl' in parsed).toBe(false);
    expect('pdfUrl' in parsed).toBe(false);
    expect('sha256' in parsed).toBe(false);
    expect('blobId' in parsed).toBe(false);
    expect(parsed.copyCount).toBe(1);
  });

  it('storageFileIdsBodySchema ограничивает пачку 1..200 UUID', () => {
    expect(storageFileIdsBodySchema.safeParse({ ids: [] }).success).toBe(false);
    expect(
      storageFileIdsBodySchema.safeParse({
        ids: Array.from({ length: STORAGE_BULK_MAX_IDS + 1 }, () => FILE_ID),
      }).success,
    ).toBe(false);
    expect(storageFileIdsBodySchema.safeParse({ ids: [FILE_ID] }).success).toBe(true);
  });

  it('storageFilesQuerySchema подставляет дефолты пагинации и сортировки', () => {
    const parsed = storageFilesQuerySchema.parse({ source: 'direct_chat', minBytes: '52428800' });
    expect(parsed.sort).toBe('totalBytes:desc');
    expect(parsed.limit).toBe(50);
    expect(parsed.minBytes).toBe(52_428_800);
  });

  it('storageOverviewResponseSchema принимает валидный снимок с null backup', () => {
    const res = storageOverviewResponseSchema.safeParse({
      disk: {
        available: true,
        totalBytes: 512_000_000_000,
        usedBytes: 300_000_000_000,
        freeBytes: 212_000_000_000,
        usedPercent: 58.6,
        mountPath: '/',
      },
      diskHealth: null,
      silo: {
        totalBytes: 200_000_000_000,
        logicalBytes: 240_000_000_000,
        savedBytes: 40_000_000_000,
        savedPercent: 16.7,
        uniqueBlobsCount: 9_800,
        uniqueActiveCount: 9_650,
        uniqueTrashCount: 150,
        reclaimableTrashBytes: 10_000_000_000,
        activeBytes: 200_000_000_000,
        versionsBytes: 15_000_000_000,
        derivativesBytes: 5_000_000_000,
        trashBytes: 12_000_000_000,
        unusedBytes: 8_000_000_000,
        activeCount: 12_400,
        trashCount: 180,
        oldVersionsCount: 410,
        topSavedFiles: [],
      },
      database: {
        totalBytes: 18_500_000_000,
        groups: [{ key: 'search', bytes: 6_200_000_000, sharePercent: 33.5, tablesCount: 4 }],
      },
      backup: null,
      bySource: [{ source: 'direct_chat', bytes: 110_000_000_000, count: 4_200 }],
      byCategory: [{ category: 'video', bytes: 95_000_000_000, count: 310 }],
      monthlyGrowth: [
        {
          month: '2026-12',
          addedBytes: 24_000_000_000,
          cumulativeBytes: 240_000_000_000,
          filesCount: 1_200,
        },
      ],
      topUsers: [
        {
          userId: USER_ID,
          displayName: 'Иванов Алексей',
          departmentName: 'Отдел ГИПов',
          avatarUrl: null,
          totalBytes: 42_000_000_000,
          directBytes: 38_000_000_000,
          filesCount: 812,
        },
      ],
      indexedAt: '2026-12-12T16:00:00.000Z',
    });
    expect(res.success).toBe(true);
  });

  it('storageTrashRowSchema проверяет диапазон daysLeft 0..30', () => {
    const base = {
      id: FILE_ID,
      name: 'point-cloud.las',
      extension: 'las',
      mime: 'application/octet-stream',
      category: 'other' as const,
      size: 180_000_000,
      totalBytes: 180_000_000,
      source: 'direct_chat' as const,
      sources: ['direct_chat' as const],
      contextLabel: 'Личный чат',
      owner: {
        id: USER_ID,
        displayName: 'Иванов Алексей',
        departmentName: null,
        avatarUrl: null,
      },
      owners: [
        {
          id: USER_ID,
          displayName: 'Иванов Алексей',
          departmentName: null,
          avatarUrl: null,
        },
      ],
      deletedAt: '2026-12-10T12:00:00.000Z',
      deletedByName: 'Администратор',
      deletedReason: 'admin_cleanup' as const,
      expiresAt: '2027-01-09T12:00:00.000Z',
      copyCount: 1,
      activeCopiesCount: 0,
    };
    expect(storageTrashRowSchema.safeParse({ ...base, daysLeft: 28 }).success).toBe(true);
    expect(storageTrashRowSchema.safeParse({ ...base, daysLeft: 31 }).success).toBe(false);
  });

  it('storageDiskHealthSchema валидирует NVMe/SSD/SAS/HDD и границы lifePercent 0..100 (#1609)', () => {
    const valid = storageDiskHealthSchema.safeParse({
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
        {
          device: 'sda',
          kind: 'hdd',
          label: 'HDD',
          model: 'WDC WD40EFAX',
          capacityBytes: 4_000_787_030_016,
          lifePercent: null,
          smartPassed: true,
          temperatureC: 37,
          powerOnHours: 12_400,
          dataWrittenBytes: null,
          availableSparePercent: null,
          mediaErrors: 0,
        },
      ],
    });
    expect(valid.success).toBe(true);

    const invalidLife = storageDiskHealthSchema.safeParse({
      collectedAt: '2026-12-16T11:00:00.000Z',
      disks: [
        {
          device: 'nvme0',
          kind: 'nvme',
          label: 'NVMe',
          model: 'KINGSTON SKC3000S512G',
          capacityBytes: null,
          lifePercent: 105,
          smartPassed: true,
          temperatureC: null,
          powerOnHours: null,
          dataWrittenBytes: null,
          availableSparePercent: null,
          mediaErrors: null,
        },
      ],
    });
    expect(invalidLife.success).toBe(false);
  });
});
