import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  ui,
  type StorageFileCategory,
  type StorageFilesSort,
  type StorageSource,
  type StorageUserRow,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { safeLocalGet, safeLocalSet } from '../../../shared/lib/safe-storage.js';
import { useListToolbar, type ListToolbarState } from '../../../shared/views/use-list-toolbar.js';
import {
  useNotifyStorageUser,
  useReindexStorage,
  useStorageCleanupSummaryQuery,
  useStorageFilesQuery,
  useStorageOverviewQuery,
  useStorageTrashQuery,
  useStorageUsersQuery,
} from '../api/storage.js';
import type { StorageFilterValues } from './storage-header.js';
import { parseStorageSection, type StorageSectionId } from './storage-section-switcher.js';

const strings = ui.portalSettings.storage;
const CHARTS_COLLAPSED_KEY = 'nodus-storage-charts-collapsed-v1';
export const STORAGE_FILES_VIEW_KEY = 'settings.storage.files';

/** URL-параметры вкладки «Хранилище» (/settings?tab=storage&...). */
export interface StorageSearchParams {
  tab?: string;
  section?: string;
  q?: string;
  ownerId?: string;
  source?: StorageSource;
  category?: StorageFileCategory;
  minBytes?: number;
  olderDays?: number;
  duplicates?: boolean;
  sort?: StorageFilesSort;
}

/**
 * Хук состояния и запросов раздела «Настройки портала → Хранилище» (#1238):
 * синхронизирует фильтры и активный раздел с URL, управляет сворачиванием
 * верхних графиков и действиями пересчёта / уведомления сотрудника.
 */
export function useStorageSectionState() {
  const search = useSearch({ strict: false }) as StorageSearchParams;
  const navigate = useNavigate();
  const section = parseStorageSection(search.section);
  const [chartsCollapsed, setChartsCollapsed] = useState(
    () => safeLocalGet(CHARTS_COLLAPSED_KEY) === '1',
  );
  const [ownerLabel, setOwnerLabel] = useState<string | undefined>(undefined);
  const [notifyTarget, setNotifyTarget] = useState<{ userId: string; displayName: string } | null>(
    null,
  );
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);

  const patchSearch = useCallback(
    (patch: Partial<StorageSearchParams>) => {
      void navigate({
        to: '/settings',
        search: (prev) => ({
          ...(prev as Record<string, unknown>),
          tab: 'storage',
          ...patch,
        }),
      });
    },
    [navigate],
  );

  const onSection = useCallback(
    (next: StorageSectionId) => {
      patchSearch({
        section: next,
        q: undefined,
        ...(next !== 'files' && next !== 'direct'
          ? {
              ownerId: undefined,
              source: undefined,
              category: undefined,
              minBytes: undefined,
              olderDays: undefined,
              duplicates: undefined,
            }
          : {}),
      });
    },
    [patchSearch],
  );

  const effectiveSource: StorageSource | undefined =
    section === 'direct' ? 'direct_chat' : search.source;
  const fileSort: StorageFilesSort = search.sort ?? 'totalBytes:desc';

  const overviewQuery = useStorageOverviewQuery(true);
  const filesQuery = useStorageFilesQuery(
    {
      q: search.q,
      ownerId: search.ownerId,
      source: effectiveSource,
      category: search.category,
      minBytes: search.minBytes,
      olderDays: search.olderDays,
      duplicatesOnly: search.duplicates,
      sort: fileSort,
    },
    section === 'files' || section === 'direct',
  );
  const usersQuery = useStorageUsersQuery({ q: search.q }, section === 'users');
  const trashQuery = useStorageTrashQuery({ q: search.q }, section === 'trash');
  const cleanupQuery = useStorageCleanupSummaryQuery(section === 'cleanup');
  const reindexMutation = useReindexStorage();
  const notifyMutation = useNotifyStorageUser();

  const fileRows = useMemo(
    () => filesQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [filesQuery.data],
  );
  const userRows = useMemo(
    () => usersQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [usersQuery.data],
  );
  const trashRows = useMemo(
    () => trashQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [trashQuery.data],
  );

  const handleOpenUserFiles = useCallback(
    (user: StorageUserRow, directOnly: boolean) => {
      setOwnerLabel(user.displayName);
      patchSearch({
        section: directOnly ? 'direct' : 'files',
        ownerId: user.userId,
        source: undefined,
        q: undefined,
      });
    },
    [patchSearch],
  );

  const resolvedOwnerName = useMemo(() => {
    if (!search.ownerId) return undefined;
    if (ownerLabel) return ownerLabel;
    return (
      userRows.find((u) => u.userId === search.ownerId)?.displayName ??
      overviewQuery.data?.topUsers.find((u) => u.userId === search.ownerId)?.displayName
    );
  }, [search.ownerId, ownerLabel, userRows, overviewQuery.data]);

  const baseToolbar = useListToolbar(STORAGE_FILES_VIEW_KEY);
  const currentQuery = search.q ?? '';
  const toolbarState = useMemo<ListToolbarState>(
    () => ({
      ...baseToolbar,
      query: currentQuery,
      setQuery: (next) => {
        const value = typeof next === 'function' ? next(currentQuery) : next;
        patchSearch({ q: value || undefined });
      },
    }),
    [baseToolbar, currentQuery, patchSearch],
  );

  const handleToggleCharts = () => {
    setChartsCollapsed((prev) => {
      const next = !prev;
      safeLocalSet(CHARTS_COLLAPSED_KEY, next ? '1' : '0');
      return next;
    });
  };

  const handleRefresh = async () => {
    try {
      await reindexMutation.mutateAsync();
      toast.success(strings.toolbar.reindexDone);
    } catch {
      void overviewQuery.refetch();
    }
  };

  const handleCycleFileSort = (fieldId: string) => {
    const [curField, curDir] = fileSort.split(':') as [string, 'asc' | 'desc'];
    const nextDir: 'asc' | 'desc' = curField === fieldId && curDir === 'desc' ? 'asc' : 'desc';
    patchSearch({ sort: `${fieldId}:${nextDir}` as StorageFilesSort });
  };

  const handleChangeFilters = (patch: Partial<StorageFilterValues>) => {
    if ('ownerName' in patch) setOwnerLabel(patch.ownerName);
    patchSearch({
      ...('ownerId' in patch ? { ownerId: patch.ownerId } : {}),
      ...('source' in patch ? { source: patch.source } : {}),
      ...('category' in patch ? { category: patch.category } : {}),
      ...('minBytes' in patch ? { minBytes: patch.minBytes } : {}),
      ...('olderDays' in patch ? { olderDays: patch.olderDays } : {}),
      ...('duplicatesOnly' in patch ? { duplicates: patch.duplicatesOnly || undefined } : {}),
    });
  };

  const handleResetFilters = () => {
    setOwnerLabel(undefined);
    patchSearch({
      ownerId: undefined,
      source: undefined,
      category: undefined,
      minBytes: undefined,
      olderDays: undefined,
      duplicates: undefined,
      q: undefined,
    });
  };

  return {
    search,
    section,
    effectiveSource,
    fileSort,
    chartsCollapsed,
    notifyTarget,
    setNotifyTarget,
    emptyTrashOpen,
    setEmptyTrashOpen,
    patchSearch,
    onSection,
    overviewQuery,
    filesQuery,
    usersQuery,
    trashQuery,
    cleanupQuery,
    reindexMutation,
    notifyMutation,
    fileRows,
    userRows,
    trashRows,
    resolvedOwnerName,
    toolbarState,
    handleOpenUserFiles,
    handleToggleCharts,
    handleRefresh,
    handleCycleFileSort,
    handleChangeFilters,
    handleResetFilters,
  };
}
