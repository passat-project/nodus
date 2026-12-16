import type {
  StorageCategoryBucket,
  StorageCleanupSummary,
  StorageFileCategory,
  StorageFileRow,
  StorageOverviewResponse,
  StorageSource,
  StorageSourceBucket,
  StorageTrashRow,
  StorageUserRow,
} from '@nodus/contracts';

import {
  createInitialCleanupSummary,
  createInitialMockTrash,
  MOCK_DATABASE_STATS,
  MOCK_MONTHLY_GROWTH,
} from './storage-mock-aux.js';
import {
  createInitialMockFiles,
  MOCK_FILE_SHARED_GROUPS,
  MOCK_OWNERS,
} from './storage-mock-data.js';

const DISK_TOTAL_BYTES = 512 * 1024 * 1024 * 1024;
const DISK_SYSTEM_OVERHEAD_BYTES = 48 * 1024 * 1024 * 1024;
export const S3_ORPHAN_BYTES = 780 * 1024 * 1024;

/** Мутабельное состояние мок-мира «Хранилища» (#1238). */
export interface StorageMockWorld {
  files: StorageFileRow[];
  trash: StorageTrashRow[];
  cleanup: StorageCleanupSummary;
  indexedAt: string;
  notifiedAt: Map<string, number>;
}

export const storageMockWorld: StorageMockWorld = {
  files: createInitialMockFiles(),
  trash: createInitialMockTrash(MOCK_OWNERS),
  cleanup: createInitialCleanupSummary(),
  indexedAt: new Date().toISOString(),
  notifiedAt: new Map<string, number>(),
};

/** Сброс мок-состояния для детерминированных unit-тестов. */
export function resetStorageMockState(): void {
  storageMockWorld.files = createInitialMockFiles();
  storageMockWorld.trash = createInitialMockTrash(MOCK_OWNERS);
  storageMockWorld.cleanup = createInitialCleanupSummary();
  storageMockWorld.indexedAt = new Date().toISOString();
  storageMockWorld.notifiedAt.clear();
}

/** Агрегация объёма по сотрудникам на лету из текущего списка файлов. */
export function buildMockUsers(): StorageUserRow[] {
  const byUser = new Map<string, StorageUserRow>();
  const totalAll = storageMockWorld.files.reduce((acc, f) => acc + f.totalBytes, 0) || 1;
  for (const f of storageMockWorld.files) {
    const existing = byUser.get(f.owner.id);
    const isDirect = f.source === 'direct_chat';
    const isWork = f.source === 'group_chat' || f.source === 'task' || f.source === 'project';
    const isDocs = f.source === 'letter' || f.source === 'letter_chat' || f.source === 'kb';
    if (!existing) {
      byUser.set(f.owner.id, {
        userId: f.owner.id,
        displayName: f.owner.displayName,
        departmentName: f.owner.departmentName,
        avatarUrl: f.owner.avatarUrl,
        filesCount: 1,
        totalBytes: f.totalBytes,
        sharePercent: 0,
        directBytes: isDirect ? f.totalBytes : 0,
        workChatsBytes: isWork ? f.totalBytes : 0,
        docsBytes: isDocs ? f.totalBytes : 0,
        largestFileBytes: f.totalBytes,
        largestFileName: f.name,
        lastUploadAt: f.createdAt,
      });
    } else {
      existing.filesCount += 1;
      existing.totalBytes += f.totalBytes;
      if (isDirect) existing.directBytes += f.totalBytes;
      if (isWork) existing.workChatsBytes += f.totalBytes;
      if (isDocs) existing.docsBytes += f.totalBytes;
      if (f.totalBytes > existing.largestFileBytes) {
        existing.largestFileBytes = f.totalBytes;
        existing.largestFileName = f.name;
      }
      if (!existing.lastUploadAt || f.createdAt > existing.lastUploadAt) {
        existing.lastUploadAt = f.createdAt;
      }
    }
  }
  return [...byUser.values()].map((u) => ({
    ...u,
    sharePercent: Number(((u.totalBytes / totalAll) * 100).toFixed(1)),
  }));
}

/** Пересчёт полной сводки диска, SILO, БД, корзины и графиков для `/overview`. */
export function buildMockOverview(): StorageOverviewResponse {
  const { files, trash, cleanup, indexedAt } = storageMockWorld;
  const activeBytes = files.reduce((s, f) => s + f.size, 0);
  const versionsBytes = files.reduce((s, f) => s + f.versionsBytes, 0);
  const derivativesBytes = files.reduce((s, f) => s + f.derivativesBytes, 0);
  const trashBytes = trash.reduce((s, t) => s + t.totalBytes, 0);
  const unusedBytes =
    cleanup.oldVersions.bytes +
    cleanup.unclaimedAndExports.bytes +
    cleanup.staleAvatarsAndPreviews.bytes +
    (cleanup.s3Orphans?.orphanBytes ?? 0);
  const logicalBytes = activeBytes + versionsBytes + derivativesBytes + trashBytes;
  // Физический объём SILO учитывает каждый общий CAS-блоб ровно один раз (#1504).
  const seenGroups = new Set<string>();
  let physicalActiveOriginals = 0;
  let uniqueBlobsCount = 0;
  for (const f of files) {
    const group = MOCK_FILE_SHARED_GROUPS.get(f.id);
    if (group) {
      if (!seenGroups.has(group)) {
        seenGroups.add(group);
        physicalActiveOriginals += f.size;
        uniqueBlobsCount += 1;
      }
    } else {
      physicalActiveOriginals += f.size;
      uniqueBlobsCount += 1;
    }
  }
  const activeGroups = new Set(seenGroups);
  const uniqueActiveCount = uniqueBlobsCount;
  let reclaimableTrashBytes = 0;
  let uniqueTrashCount = 0;
  const seenTrashGroups = new Set<string>();
  for (const t of trash) {
    const group = MOCK_FILE_SHARED_GROUPS.get(t.id);
    if (group) {
      if (!seenTrashGroups.has(group)) {
        seenTrashGroups.add(group);
        uniqueTrashCount += 1;
        if (!activeGroups.has(group)) {
          reclaimableTrashBytes += t.totalBytes;
          uniqueBlobsCount += 1;
        }
      }
    } else {
      uniqueTrashCount += 1;
      reclaimableTrashBytes += t.totalBytes;
      uniqueBlobsCount += 1;
    }
  }
  const byGroup = new Map<string, StorageFileRow[]>();
  for (const f of files) {
    const g = MOCK_FILE_SHARED_GROUPS.get(f.id);
    if (!g) continue;
    const arr = byGroup.get(g) ?? [];
    arr.push(f);
    byGroup.set(g, arr);
  }
  const topSavedFiles = [...byGroup.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      const sorted = [...g].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const first = sorted[0]!;
      return {
        id: first.id,
        name: first.name,
        mime: first.mime,
        category: first.category,
        copyCount: g.length,
        physicalBytes: first.size,
        savedBytes: (g.length - 1) * first.size,
      };
    })
    .sort((a, b) => b.savedBytes - a.savedBytes)
    .slice(0, 5);
  const siloTotal =
    physicalActiveOriginals + versionsBytes + derivativesBytes + reclaimableTrashBytes;
  const savedBytes = Math.max(0, logicalBytes - siloTotal);
  const savedPercent =
    logicalBytes > 0 ? Number(((savedBytes / logicalBytes) * 100).toFixed(1)) : 0;
  const diskUsed = Math.min(
    DISK_TOTAL_BYTES,
    DISK_SYSTEM_OVERHEAD_BYTES + MOCK_DATABASE_STATS.totalBytes + siloTotal,
  );

  const sourceMap = new Map<StorageSource, StorageSourceBucket>();
  const catMap = new Map<StorageFileCategory, StorageCategoryBucket>();
  for (const f of files) {
    const sb = sourceMap.get(f.source) ?? { source: f.source, bytes: 0, count: 0 };
    sb.bytes += f.totalBytes;
    sb.count += 1;
    sourceMap.set(f.source, sb);

    const cb = catMap.get(f.category) ?? { category: f.category, bytes: 0, count: 0 };
    cb.bytes += f.totalBytes;
    cb.count += 1;
    catMap.set(f.category, cb);
  }

  const users = buildMockUsers().sort((a, b) => b.totalBytes - a.totalBytes);
  return {
    disk: {
      available: true,
      totalBytes: DISK_TOTAL_BYTES,
      usedBytes: diskUsed,
      freeBytes: Math.max(0, DISK_TOTAL_BYTES - diskUsed),
      usedPercent: Number(((diskUsed / DISK_TOTAL_BYTES) * 100).toFixed(1)),
      mountPath: '/srv/nodus',
    },
    diskHealth: {
      collectedAt: indexedAt,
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
          kind: 'ssd',
          label: 'SSD',
          model: 'Samsung SSD 870 EVO 1TB',
          capacityBytes: 1_000_204_886_016,
          lifePercent: 94,
          smartPassed: true,
          temperatureC: 36,
          powerOnHours: 4_120,
          dataWrittenBytes: 14_500_000_000_000,
          availableSparePercent: null,
          mediaErrors: 0,
        },
      ],
    },
    silo: {
      totalBytes: siloTotal,
      logicalBytes,
      savedBytes,
      savedPercent,
      uniqueBlobsCount,
      uniqueActiveCount,
      uniqueTrashCount,
      reclaimableTrashBytes,
      activeBytes,
      versionsBytes,
      derivativesBytes,
      trashBytes,
      unusedBytes,
      activeCount: files.length,
      trashCount: trash.length,
      oldVersionsCount: cleanup.oldVersions.count,
      topSavedFiles,
    },
    database: MOCK_DATABASE_STATS,
    backup: {
      lastDailyAt: new Date(Date.now() - 8 * 3_600_000).toISOString(),
      lastDailyOk: true,
      lastVerifyAt: new Date(Date.now() - 11 * 86_400_000).toISOString(),
      lastVerifyOk: true,
      lastSizeBytes: 3_420_000_000,
    },
    bySource: [...sourceMap.values()].sort((a, b) => b.bytes - a.bytes),
    byCategory: [...catMap.values()].sort((a, b) => b.bytes - a.bytes),
    monthlyGrowth: [...MOCK_MONTHLY_GROWTH],
    topUsers: users.slice(0, 6).map((u) => ({
      userId: u.userId,
      displayName: u.displayName,
      departmentName: u.departmentName,
      avatarUrl: u.avatarUrl,
      totalBytes: u.totalBytes,
      directBytes: u.directBytes,
      filesCount: u.filesCount,
    })),
    indexedAt,
  };
}

/** Считает реально освобождаемый физический объём при удалении записей корзины в MSW (#1504). */
export function calcMockPurgeFreedBytes(
  targets: readonly StorageTrashRow[],
  remainingTrash: readonly StorageTrashRow[],
): number {
  const liveGroups = new Set<string>();
  for (const f of storageMockWorld.files) {
    const g = MOCK_FILE_SHARED_GROUPS.get(f.id);
    if (g) liveGroups.add(g);
  }
  for (const t of remainingTrash) {
    const g = MOCK_FILE_SHARED_GROUPS.get(t.id);
    if (g) liveGroups.add(g);
  }
  const freedGroups = new Set<string>();
  let freedBytes = 0;
  for (const t of targets) {
    const g = MOCK_FILE_SHARED_GROUPS.get(t.id);
    if (g) {
      if (!liveGroups.has(g) && !freedGroups.has(g)) {
        freedGroups.add(g);
        freedBytes += t.totalBytes;
      }
    } else {
      freedBytes += t.totalBytes;
    }
  }
  return freedBytes;
}
