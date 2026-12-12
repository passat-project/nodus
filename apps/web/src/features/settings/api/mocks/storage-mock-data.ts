import type { StorageFileRow, StorageOwnerRef } from '@nodus/contracts';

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
  const versionsBytes = opts?.versionsBytes ?? 0;
  const derivativesBytes = opts?.derivativesBytes ?? Math.round(size * 0.02);
  return {
    id: `55000000-0000-4000-8123-${String(idx).padStart(12, '0')}`,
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
    contextLabel,
    owner: MOCK_OWNERS[ownerIdx]!,
    createdAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    locked: source === 'letter',
    isDuplicateCandidate: opts?.dup ?? false,
  };
}

/** Начальный список активных файлов мок-мира (с тяжёлыми видео, облаками точек и письмами). */
export function createInitialMockFiles(): StorageFileRow[] {
  return MOCK_FILE_SEEDS.map(makeFile);
}
