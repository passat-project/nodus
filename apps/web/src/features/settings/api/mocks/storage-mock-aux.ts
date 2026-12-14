import type {
  StorageCleanupSummary,
  StorageDatabaseStats,
  StorageDeleteReason,
  StorageFileCategory,
  StorageMonthlyPoint,
  StorageOwnerRef,
  StorageSource,
  StorageTrashRow,
} from '@nodus/contracts';

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

function makeTrashItem(
  owners: readonly StorageOwnerRef[],
  idx: number,
  ownerIdx: number,
  name: string,
  extension: string,
  mime: string,
  category: StorageFileCategory,
  size: number,
  source: StorageSource,
  contextLabel: string | null,
  deletedDaysAgo: number,
  reason: StorageDeleteReason,
): StorageTrashRow {
  const deletedAt = new Date(Date.now() - deletedDaysAgo * 86_400_000);
  const expiresAt = new Date(deletedAt.getTime() + 30 * 86_400_000);
  return {
    id: `55000000-0000-4000-8999-${String(idx).padStart(12, '0')}`,
    name,
    extension,
    mime,
    category,
    size,
    totalBytes: Math.round(size * 1.03),
    source,
    sources: [source],
    contextLabel,
    owner: owners[ownerIdx]!,
    owners: [owners[ownerIdx]!],
    deletedAt: deletedAt.toISOString(),
    deletedByName:
      reason === 'admin_cleanup' ? 'Администратор портала' : owners[ownerIdx]!.displayName,
    deletedReason: reason,
    expiresAt: expiresAt.toISOString(),
    daysLeft: Math.max(0, 30 - deletedDaysAgo),
    copyCount: 1,
    activeCopiesCount: 0,
  };
}

/** Начальные файлы в 30-дневной корзине мок-мира (#1238). */
export function createInitialMockTrash(owners: readonly StorageOwnerRef[]): StorageTrashRow[] {
  return [
    makeTrashItem(
      owners,
      1,
      0,
      'Черновой_ролик_квадрокоптер_дубль1.mp4',
      'mp4',
      'video/mp4',
      'video',
      Math.round(4.2 * GB),
      'direct_chat',
      'Личный чат',
      2,
      'admin_cleanup',
    ),
    makeTrashItem(
      owners,
      2,
      2,
      'Облако_точек_старый_экспорт.las',
      'las',
      'application/octet-stream',
      'other',
      Math.round(3.1 * GB),
      'direct_chat',
      'Личный чат',
      11,
      'chat_message_deleted',
    ),
    makeTrashItem(
      owners,
      3,
      1,
      'Архив_визуализаций_вариант_А.zip',
      'zip',
      'application/zip',
      'archive',
      Math.round(1.6 * GB),
      'group_chat',
      'Архитектура — обсуждение',
      21,
      'attachment_detached',
    ),
    makeTrashItem(
      owners,
      4,
      4,
      'Аватар_оригинал_старый.png',
      'png',
      'image/png',
      'image',
      8 * MB,
      'avatar',
      null,
      27,
      'avatar_replaced',
    ),
  ];
}

/** Начальная сводка безопасной уборки в мок-мире. */
export function createInitialCleanupSummary(): StorageCleanupSummary {
  return {
    oldVersions: { count: 23, bytes: Math.round(4.0 * GB) },
    unclaimedAndExports: { count: 14, bytes: Math.round(1.1 * GB) },
    staleAvatarsAndPreviews: { count: 86, bytes: 340 * MB },
    s3Orphans: null,
  };
}

/** Распределение таблиц PostgreSQL для демо-экрана. */
export const MOCK_DATABASE_STATS: StorageDatabaseStats = {
  totalBytes: Math.round(19.4 * GB),
  groups: [
    { key: 'search', bytes: Math.round(6.8 * GB), sharePercent: 35.1, tablesCount: 4 },
    { key: 'ocr', bytes: Math.round(4.2 * GB), sharePercent: 21.6, tablesCount: 2 },
    { key: 'chat', bytes: Math.round(3.9 * GB), sharePercent: 20.1, tablesCount: 15 },
    { key: 'tasks_projects', bytes: Math.round(2.1 * GB), sharePercent: 10.8, tablesCount: 18 },
    { key: 'correspondence', bytes: Math.round(1.3 * GB), sharePercent: 6.7, tablesCount: 9 },
    { key: 'system', bytes: Math.round(1.1 * GB), sharePercent: 5.7, tablesCount: 12 },
  ],
};

/** Помесячный прирост за 6 месяцев для графика динамики. */
export const MOCK_MONTHLY_GROWTH: readonly StorageMonthlyPoint[] = [
  {
    month: '2026-07',
    addedBytes: Math.round(11.4 * GB),
    cumulativeBytes: Math.round(28 * GB),
    filesCount: 1840,
  },
  {
    month: '2026-08',
    addedBytes: Math.round(14.2 * GB),
    cumulativeBytes: Math.round(42.2 * GB),
    filesCount: 2310,
  },
  {
    month: '2026-09',
    addedBytes: Math.round(18.6 * GB),
    cumulativeBytes: Math.round(60.8 * GB),
    filesCount: 2940,
  },
  {
    month: '2026-10',
    addedBytes: Math.round(16.1 * GB),
    cumulativeBytes: Math.round(76.9 * GB),
    filesCount: 2680,
  },
  {
    month: '2026-11',
    addedBytes: Math.round(21.8 * GB),
    cumulativeBytes: Math.round(98.7 * GB),
    filesCount: 3420,
  },
  {
    month: '2026-12',
    addedBytes: Math.round(24.5 * GB),
    cumulativeBytes: Math.round(123.2 * GB),
    filesCount: 3890,
  },
];
