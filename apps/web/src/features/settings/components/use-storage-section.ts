import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  effectiveFilterTree,
  ui,
  type SavedView,
  type StorageDeleteReason,
  type StorageFileCategory,
  type StorageFilesSort,
  type StorageSource,
  type StorageUserRow,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { safeLocalGet, safeLocalSet } from '../../../shared/lib/safe-storage.js';
import { filterTreeToFilterState } from '../../../shared/views/filter-tree-codec.js';
import type { FilterState } from '../../../shared/views/list-filters.js';
import {
  useFilterWorkspace,
  type FilterWorkspaceState,
} from '../../../shared/views/use-filter-workspace.js';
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
  reason?: StorageDeleteReason;
  sort?: StorageFilesSort;
}

/** Преобразует состояние фильтров `ListToolbar` в патч URL-параметров раздела. */
function filterStateToSearchPatch(
  section: StorageSectionId,
  state: FilterState,
): Partial<StorageSearchParams> {
  if (section === 'trash') {
    const reason = typeof state.reason === 'string' && state.reason ? state.reason : undefined;
    return { reason: reason as StorageDeleteReason | undefined };
  }
  const str = (k: string) => (typeof state[k] === 'string' && state[k] ? state[k] : undefined);
  const num = (k: string) => {
    const v = str(k);
    return v ? Number(v) : undefined;
  };
  return {
    ownerId: str('ownerId'),
    source: section === 'files' ? (str('source') as StorageSource | undefined) : undefined,
    category: str('category') as StorageFileCategory | undefined,
    minBytes: num('minBytes'),
    olderDays: num('olderDays'),
  };
}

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

  const urlFilters = useMemo<FilterState>(() => {
    if (section === 'trash') {
      return search.reason ? { reason: search.reason } : {};
    }
    if (section !== 'files' && section !== 'direct') return {};
    const f: FilterState = {};
    if (section === 'files' && search.source) f.source = search.source;
    if (search.category) f.category = search.category;
    if (search.minBytes) f.minBytes = String(search.minBytes);
    if (search.olderDays) f.olderDays = String(search.olderDays);
    if (search.ownerId) f.ownerId = search.ownerId;
    return f;
  }, [section, search]);

  const baseWorkspace = useFilterWorkspace({
    viewKey: `${STORAGE_FILES_VIEW_KEY}.${section}`,
    entity: 'storage',
    defs: filterDefs,
    builtinPresets,
    advancedEnabled: false,
  });
  const currentQuery = search.q ?? '';

  const applyFilterState = useCallback(
    (next: FilterState) => {
      if (!next.ownerId) setOwnerLabel(undefined);
      baseWorkspace.setFilters(next);
      patchSearch(filterStateToSearchPatch(section, next));
    },
    [baseWorkspace, patchSearch, section],
  );

  const toolbarState = useMemo<FilterWorkspaceState>(
    () => ({
      ...baseWorkspace,
      query: currentQuery,
      filters: urlFilters,
      setQuery: (next) => {
        const value = typeof next === 'function' ? next(currentQuery) : next;
        patchSearch({ q: value || undefined });
      },
      setFilter: (id, value) => {
        const next = { ...urlFilters };
        if (value === undefined || value === '') delete next[id];
        else next[id] = value;
        applyFilterState(next);
      },
      setFilters: applyFilterState,
      resetAll: () => {
        baseWorkspace.resetAll();
        if (urlFilters.ownerId) setOwnerLabel(undefined);
        patchSearch(filterStateToSearchPatch(section, {}));
      },
      applySavedView: (view: SavedView) => {
        baseWorkspace.applySavedView(view);
        const next = filterTreeToFilterState(effectiveFilterTree(view));
        if (!next.ownerId) setOwnerLabel(undefined);
        patchSearch(filterStateToSearchPatch(section, next));
      },
      applyBuiltin: (builtinId: string) => {
        baseWorkspace.applyBuiltin(builtinId);
        const preset = builtinPresets.find((p) => p.id === builtinId);
        const next = preset ? { ...preset.state } : {};
        if (!next.ownerId) setOwnerLabel(undefined);
        patchSearch(filterStateToSearchPatch(section, next));
      },
    }),
    [
      baseWorkspace,
      builtinPresets,
      currentQuery,
      urlFilters,
      patchSearch,
      applyFilterState,
      section,
    ],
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
