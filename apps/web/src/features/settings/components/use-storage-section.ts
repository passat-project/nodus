import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  ui,
  type StorageFilesSort,
  type StorageSource,
  type StorageUserRow,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { safeLocalGet, safeLocalSet } from '../../../shared/lib/safe-storage.js';
import {
  useNotifyStorageUser,
  useReindexStorage,
  useStorageCleanupSummaryQuery,
  useStorageFilesQuery,
  useStorageOverviewQuery,
  useStorageTrashQuery,
  useStorageUsersQuery,
} from '../api/storage.js';
import { buildStorageFilterDefs, storagePresetsForSection } from './storage-filters.js';
import { parseStorageSection, type StorageSectionId } from './storage-section-switcher.js';
import {
  STORAGE_FILES_VIEW_KEY,
  useStorageToolbarSync,
  type StorageSearchParams,
} from './use-storage-filter-sync.js';

export { STORAGE_FILES_VIEW_KEY, type StorageSearchParams };

const strings = ui.portalSettings.storage;
const CHARTS_COLLAPSED_KEY = 'nodus-storage-charts-collapsed-v1';

/**
 * Хук состояния и запросов раздела «Настройки портала → Хранилище» (#1238):
 * синхронизирует фильтры и пресеты `ListToolbar` с URL, управляет сворачиванием
 * аналитики и действиями пересчёта / уведомления сотрудника.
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
  const [siloStatsOpen, setSiloStatsOpen] = useState(false);
  const [diskHealthOpen, setDiskHealthOpen] = useState(false);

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
        reason: undefined,
        ...(next !== 'files' && next !== 'direct'
          ? {
              ownerId: undefined,
              source: undefined,
              category: undefined,
              minBytes: undefined,
              olderDays: undefined,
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
      sort: fileSort,
    },
    section === 'files' || section === 'direct',
  );
  const usersQuery = useStorageUsersQuery({ q: search.q }, section === 'users');
  const trashQuery = useStorageTrashQuery(
    { q: search.q, reason: search.reason },
    section === 'trash',
  );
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

  const builtinPresets = useMemo(() => storagePresetsForSection(section), [section]);
  const filterDefs = useMemo(
    () => buildStorageFilterDefs(section, { id: search.ownerId, name: resolvedOwnerName }),
    [section, search.ownerId, resolvedOwnerName],
  );

  const clearOwnerLabel = useCallback(() => setOwnerLabel(undefined), []);
  const toolbarState = useStorageToolbarSync({
    section,
    search,
    filterDefs,
    builtinPresets,
    patchSearch,
    onClearOwnerLabel: clearOwnerLabel,
  });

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
    siloStatsOpen,
    setSiloStatsOpen,
    diskHealthOpen,
    setDiskHealthOpen,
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
    filterDefs,
    builtinPresets,
    toolbarState,
    handleOpenUserFiles,
    handleToggleCharts,
    handleRefresh,
    handleCycleFileSort,
  };
}
