import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  effectiveFilterTree,
  type SavedView,
  type StorageDeleteReason,
  type StorageFileCategory,
  type StorageFilesSort,
  type StorageSource,
} from '@nodus/contracts';

import {
  filterStateToFilterTree,
  filterTreeToFilterState,
} from '../../../shared/views/filter-tree-codec.js';
import type { FilterFieldDef, FilterState } from '../../../shared/views/list-filters.js';
import {
  useFilterWorkspace,
  type FilterWorkspaceState,
} from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import type { StorageSectionId } from './storage-section-switcher.js';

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
export function filterStateToSearchPatch(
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

/** Извлекает текущие значения фильтров из URL-параметров раздела «Хранилище». */
function searchToUrlFilters(section: StorageSectionId, search: StorageSearchParams): FilterState {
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
}

/**
 * Синхронизирует `useFilterWorkspace` с URL-параметрами раздела «Хранилище»:
 * - при сохранении фильтра передаёт дерево от `urlFilters`, если в URL есть параметры;
 * - при отсутствии URL-параметров применяет `effectivePin` рабочего пространства.
 */
export function useStorageToolbarSync({
  section,
  search,
  filterDefs,
  builtinPresets,
  patchSearch,
  onClearOwnerLabel,
}: {
  section: StorageSectionId;
  search: StorageSearchParams;
  filterDefs: readonly FilterFieldDef<unknown>[];
  builtinPresets: readonly FilterPreset[];
  patchSearch: (patch: Partial<StorageSearchParams>) => void;
  onClearOwnerLabel: () => void;
}): FilterWorkspaceState {
  const urlFilters = useMemo(() => searchToUrlFilters(section, search), [section, search]);
  const baseWorkspace = useFilterWorkspace({
    viewKey: `${STORAGE_FILES_VIEW_KEY}.${section}`,
    entity: 'storage',
    defs: filterDefs,
    builtinPresets,
    advancedEnabled: false,
  });
  const hasUrlFilters = Object.keys(urlFilters).length > 0;
  const handledPinSectionRef = useRef<StorageSectionId | null>(null);
  const currentQuery = search.q ?? '';

  // При отсутствии URL-параметров применяем закреплённый фильтр (`effectivePin`) один раз на вкладку.
  useEffect(() => {
    if (baseWorkspace.isPlaceholderData) return;
    if (handledPinSectionRef.current === section) return;
    if (hasUrlFilters) {
      handledPinSectionRef.current = section;
      return;
    }
    const pin = baseWorkspace.effectivePin;
    if (!pin) {
      if (!baseWorkspace.isLoadingWorkspace) handledPinSectionRef.current = section;
      return;
    }
    let next: FilterState | null = null;
    if (pin.kind === 'view') {
      const found = baseWorkspace.views.find((v) => v.id === pin.viewId);
      if (found) next = filterTreeToFilterState(effectiveFilterTree(found));
    } else {
      const preset = builtinPresets.find((p) => p.id === pin.builtinId);
      if (preset) next = { ...preset.state };
    }
    if (next) {
      handledPinSectionRef.current = section;
      patchSearch(filterStateToSearchPatch(section, next));
    } else if (!baseWorkspace.isLoadingWorkspace) {
      handledPinSectionRef.current = section;
    }
  }, [
    baseWorkspace.effectivePin,
    baseWorkspace.isLoadingWorkspace,
    baseWorkspace.isPlaceholderData,
    baseWorkspace.views,
    builtinPresets,
    hasUrlFilters,
    patchSearch,
    section,
  ]);

  const applyFilterState = useCallback(
    (next: FilterState) => {
      if (!next.ownerId) onClearOwnerLabel();
      baseWorkspace.setFilters(next);
      patchSearch(filterStateToSearchPatch(section, next));
    },
    [baseWorkspace, onClearOwnerLabel, patchSearch, section],
  );

  return useMemo<FilterWorkspaceState>(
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
        if (urlFilters.ownerId) onClearOwnerLabel();
        patchSearch(filterStateToSearchPatch(section, {}));
      },
      applySavedView: (view: SavedView) => {
        baseWorkspace.applySavedView(view);
        const next = filterTreeToFilterState(effectiveFilterTree(view));
        if (!next.ownerId) onClearOwnerLabel();
        patchSearch(filterStateToSearchPatch(section, next));
      },
      applyBuiltin: (builtinId: string) => {
        baseWorkspace.applyBuiltin(builtinId);
        const preset = builtinPresets.find((p) => p.id === builtinId);
        const next = preset ? { ...preset.state } : {};
        if (!next.ownerId) onClearOwnerLabel();
        patchSearch(filterStateToSearchPatch(section, next));
      },
      // Если в URL уже заданы параметры, сохраняем их дерево вместо внутреннего состояния workspace.
      savePreset: (name: string) => {
        const treeOverride = hasUrlFilters
          ? filterStateToFilterTree(urlFilters, filterDefs)
          : undefined;
        void baseWorkspace.saveFilter({
          name,
          ...(treeOverride !== undefined ? { treeOverride } : {}),
        });
      },
      saveFilter: (opts) => {
        const treeOverride =
          opts.treeOverride !== undefined
            ? opts.treeOverride
            : hasUrlFilters
              ? filterStateToFilterTree(urlFilters, filterDefs)
              : undefined;
        return baseWorkspace.saveFilter({
          ...opts,
          ...(treeOverride !== undefined ? { treeOverride } : {}),
        });
      },
    }),
    [
      applyFilterState,
      baseWorkspace,
      builtinPresets,
      currentQuery,
      filterDefs,
      hasUrlFilters,
      onClearOwnerLabel,
      patchSearch,
      section,
      urlFilters,
    ],
  );
}
