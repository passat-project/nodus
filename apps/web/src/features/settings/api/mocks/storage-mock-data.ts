import type {
  StorageFileRow,
  StorageFileUsagesResponse,
  StorageOwnerRef,
  StorageTrashRow,
} from '@nodus/contracts';

import { MOCK_FILE_SEEDS, type MockFileSeed } from './storage-mock-seeds.js';

/** Демо-сотрудники для реалистичного мок-мира «Хранилища» (#1238). */
export const MOCK_OWNERS: readonly StorageOwnerRef[] = [
  {
    id: '55000000-0000-4000-8000-000000000011',
    displayName: 'Ковалёв Дмитрий',
    departmentName: 'Отдел ГИПов',
    avatarUrl: null,
  },
  {
    id: '55000000-0000-4000-8000-000000000012',
    displayName: 'Савицкая Елена',
    departmentName: 'Архитектурный отдел',
    avatarUrl: null,
  },
  {
    id: '55000000-0000-4000-8000-000000000013',
    displayName: 'Морозов Артём',
    departmentName: 'Технологический отдел',
    avatarUrl: null,
  },
  {
    id: '55000000-0000-4000-8000-000000000014',
    displayName: 'Кравченко Виктория',
    departmentName: 'Канцелярия',
    avatarUrl: null,
  },
  {
    id: '55000000-0000-4000-8000-000000000015',
    displayName: 'Петров Игорь',
    departmentName: 'Конструкторский отдел',
    avatarUrl: null,
  },
  {
    id: '55000000-0000-4000-8000-000000000016',
    displayName: 'Соколова Наталья',
    departmentName: 'Сметный отдел',
    avatarUrl: null,
  },
];

/** Внутренняя карта `fileId -> sharedGroup` для симуляции CAS-дедупликации в моках (#1504). */
export const MOCK_FILE_SHARED_GROUPS = new Map<string, string>();

/** Сборка строки мок-файла из компактного описания сида. */
function makeFile(seed: MockFileSeed): StorageFileRow {
  const [
    idx,
    ownerIdx,
    name,
    extension,
    mime,
    category,
    size,
    source,
    contextLabel,
    daysAgo,
    opts,
  ] = seed;
  const id = `55000000-0000-4000-8123-${String(idx).padStart(12, '0')}`;
  if (opts?.sharedGroup) {
    MOCK_FILE_SHARED_GROUPS.set(id, opts.sharedGroup);
  }
  const versionsBytes = opts?.versionsBytes ?? 0;
  const derivativesBytes = opts?.derivativesBytes ?? Math.round(size * 0.02);
  return {
    id,
    name,
    extension,
    mime,
    category,
    size,
    versionsBytes,
    derivativesBytes,
    totalBytes: size + versionsBytes + derivativesBytes,
    versionCount: opts?.versionCount ?? 1,
    source,
    sources: [source],
    contextLabel,
    owner: MOCK_OWNERS[ownerIdx]!,
    owners: [MOCK_OWNERS[ownerIdx]!],
    createdAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    locked: source === 'letter',
    copyCount: 1,
  };
}

/** Пересчитывает агрегированные поля `copyCount`, `owners`, `sources`, `locked` по CAS-группам. */
export function syncMockSharedCounts(files: StorageFileRow[]): StorageFileRow[] {
  const byGroup = new Map<string, StorageFileRow[]>();
  for (const f of files) {
    const key = MOCK_FILE_SHARED_GROUPS.get(f.id) ?? f.id;
    const list = byGroup.get(key) ?? [];
    list.push(f);
    byGroup.set(key, list);
  }
  return files.map((f) => {
    const key = MOCK_FILE_SHARED_GROUPS.get(f.id) ?? f.id;
    const group = byGroup.get(key) ?? [f];
    const ownerMap = new Map(group.map((g) => [g.owner.id, g.owner]));
    const sources = [...new Set(group.map((g) => g.source))];
    return {
      ...f,
      owners: [...ownerMap.values()],
      sources,
      locked: group.some((g) => g.locked),
      copyCount: group.length,
    };
  });
}

/** Начальный список активных файлов мок-мира (с тяжёлыми видео, облаками точек и письмами). */
export function createInitialMockFiles(): StorageFileRow[] {
  MOCK_FILE_SHARED_GROUPS.clear();
  return syncMockSharedCounts(MOCK_FILE_SEEDS.map(makeFile));
}

/** Группирует активные мок-файлы по физическому CAS-блобу (1 строка = 1 файл на диске). */
export function groupMockFiles(files: StorageFileRow[]): StorageFileRow[] {
  const all = syncMockSharedCounts(files);
  const grouped = new Map<string, StorageFileRow>();
  for (const f of all) {
    const gkey = MOCK_FILE_SHARED_GROUPS.get(f.id) ?? f.id;
    const cur = grouped.get(gkey);
    if (!cur || f.createdAt < cur.createdAt) {
      grouped.set(gkey, { ...f, contextLabel: f.copyCount === 1 ? f.contextLabel : null });
    }
  }
  return [...grouped.values()];
}

/** Расширяет набор ID в мок-мире до всех копий тех же CAS-групп. */
export function expandMockIds(
  ids: readonly string[],
  pool: ReadonlyArray<{ id: string }>,
  includeAll?: boolean,
): Set<string> {
  const idSet = new Set(ids);
  if (!includeAll) return idSet;
  for (const id of ids) {
    const g = MOCK_FILE_SHARED_GROUPS.get(id);
    if (!g) continue;
    for (const item of pool) {
      if (MOCK_FILE_SHARED_GROUPS.get(item.id) === g) idSet.add(item.id);
    }
  }
  return idSet;
}

/** Собирает ответ `/files/:id/usages` по мок-файлам. */
export function buildMockFileUsages(
  files: readonly StorageFileRow[],
  id: string,
): StorageFileUsagesResponse | null {
  const target = files.find((f) => f.id === id);
  if (!target) return null;
  const gkey = MOCK_FILE_SHARED_GROUPS.get(target.id);
  const copies = gkey ? files.filter((f) => MOCK_FILE_SHARED_GROUPS.get(f.id) === gkey) : [target];
  const items = [...copies]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((c) => ({
      id: c.id,
      name: c.name,
      source: c.source,
      contextLabel: c.contextLabel,
      owner: c.owner,
      createdAt: c.createdAt,
      locked: c.locked,
      versionCount: c.versionCount,
    }));
  return { items, totalCount: items.length };
}

/** Преобразует активный мок-файл в запись 30-дневной корзины. */
export function mockFileToTrashRow(f: StorageFileRow, deletedByName: string): StorageTrashRow {
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 86_400_000);
  return {
    id: f.id,
    name: f.name,
    extension: f.extension,
    mime: f.mime,
    category: f.category,
    size: f.size,
    totalBytes: f.totalBytes,
    source: f.source,
    sources: [f.source],
    contextLabel: f.contextLabel,
    owner: f.owner,
    owners: [f.owner],
    deletedAt: now.toISOString(),
    deletedByName,
    deletedReason: 'admin_cleanup',
    expiresAt: expires.toISOString(),
    daysLeft: 30,
    copyCount: 1,
    activeCopiesCount: 0,
  };
}

/** Преобразует запись корзины обратно в активный мок-файл. */
export function mockTrashToFileRow(t: StorageTrashRow): StorageFileRow {
  return {
    id: t.id,
    name: t.name,
    extension: t.extension,
    mime: t.mime,
    category: t.category,
    size: t.size,
    versionsBytes: 0,
    derivativesBytes: Math.max(0, t.totalBytes - t.size),
    totalBytes: t.totalBytes,
    versionCount: 1,
    source: t.source,
    sources: [t.source],
    contextLabel: t.contextLabel,
    owner: t.owner,
    owners: [t.owner],
    createdAt: t.deletedAt,
    locked: t.source === 'letter',
    copyCount: 1,
  };
}
