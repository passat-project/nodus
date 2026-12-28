import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { FilterGroup } from '@nodus/contracts';

import type { FilterState } from '../../../shared/views/list-filters.js';
import type { InitialFilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import {
  isTasksFilterSearchInSync,
  parseTasksUrlState,
  serializeTasksFilterSearch,
  toInitialFilterWorkspaceState,
} from './tasks-url-state.js';

/**
 * Читает стартовое состояние поиска и фильтров из URL при монтировании вида `/tasks`
 * (переключение «Канбан ↔ Список» и F5), не ломая закреплённые скрепкой виды (#1970).
 */
export function useInitialTasksWorkspaceState(
  presets: readonly FilterPreset[],
): InitialFilterWorkspaceState {
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const [initialState] = useState(() =>
    toInitialFilterWorkspaceState(parseTasksUrlState(routeSearch, presets)),
  );
  return initialState;
}

/**
 * Зеркалирует активный поиск и ручные изменения фильтров `useFilterWorkspace` в URL
 * (`replace: true`), пропуская лишние навигации, если URL уже синхронизирован (#1970).
 */
export function useSyncTasksFiltersToUrl(params: {
  query: string;
  filters: FilterState;
  activeBuiltinId: string | null;
  activeViewId: string | null;
  advancedTree: FilterGroup | null;
  isUserTouched: boolean;
}): void {
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const routeSearchRef = useRef(routeSearch);
  routeSearchRef.current = routeSearch;

  const patch = useMemo(
    () =>
      serializeTasksFilterSearch({
        query: params.query,
        filters: params.filters,
        activeBuiltinId: params.activeBuiltinId,
        activeViewId: params.activeViewId,
        advancedTree: params.advancedTree,
        isUserTouched: params.isUserTouched,
      }),
    [
      params.activeBuiltinId,
      params.activeViewId,
      params.advancedTree,
      params.filters,
      params.isUserTouched,
      params.query,
    ],
  );

  useEffect(() => {
    if (isTasksFilterSearchInSync(routeSearchRef.current, patch)) return;
    void navigate({
      to: '.',
      search: (prev) => ({
        ...(prev as Record<string, unknown>),
        ...patch,
      }),
      replace: true,
    });
  }, [navigate, patch]);
}
