import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useRouterState, useSearch } from '@tanstack/react-router';
import type { FilterGroup } from '@nodus/contracts';

import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import type { FilterState } from '../../../shared/views/list-filters.js';
import type { InitialFilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import {
  isTasksFilterSearchInSync,
  parseTasksUrlState,
  serializeTasksFilterSearch,
  toInitialFilterWorkspaceState,
} from './tasks-url-state.js';

/** Проверяет, принадлежит ли текущий маршрут разделу «Задачи» (с учётом мобильного пейджера `/projects`, #1466, #1970). */
export function isTasksPathname(pathname: string, isMobile: boolean): boolean {
  return pathname === '/tasks' || (isMobile && pathname === '/projects');
}

/**
 * Читает стартовое состояние поиска и фильтров из переданного URL search-объекта
 * разово при монтировании вида `/tasks` (без лишней подписки на `useSearch`, #1970).
 */
export function useInitialTasksWorkspaceState(
  presets: readonly FilterPreset[],
  initialSearch: Record<string, unknown> | undefined,
): InitialFilterWorkspaceState {
  const [initialState] = useState(() =>
    initialSearch ? toInitialFilterWorkspaceState(parseTasksUrlState(initialSearch, presets)) : {},
  );
  return initialState;
}

/**
 * Зеркалирует активный поиск (с дебаунсом 250 мс, но мгновенной очисткой) и ручные
 * изменения фильтров `useFilterWorkspace` в URL (`replace: true`), защищая чужие
 * маршруты при уходе со страницы и неактивные вкладки мобильного пейджера (#1466, #1970).
 */
export function useSyncTasksFiltersToUrl(params: {
  enabled: boolean;
  isMobile: boolean;
  query: string;
  filters: FilterState;
  activeBuiltinId: string | null;
  activeViewId: string | null;
  advancedTree: FilterGroup | null;
  isUserTouched: boolean;
}): void {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const routeSearchRef = useRef(routeSearch);
  routeSearchRef.current = routeSearch;
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // Не дёргаем `history.replaceState` и `localStorage` на каждую клавишу ввода поиска (#1970),
  // но очистку поля фиксируем в URL сразу.
  const debouncedQuery = useDebouncedValue(params.query, 250);
  const urlQuery = params.query === '' ? '' : debouncedQuery;

  const patch = useMemo(
    () =>
      serializeTasksFilterSearch({
        query: urlQuery,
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
      urlQuery,
    ],
  );

  useEffect(() => {
    if (!params.enabled || !isTasksPathname(pathnameRef.current, params.isMobile)) return;
    if (isTasksFilterSearchInSync(routeSearchRef.current, patch)) return;
    void navigate({
      to: '.',
      search: (prev) => ({
        ...(prev as Record<string, unknown>),
        ...patch,
      }),
      replace: true,
    });
  }, [navigate, params.enabled, params.isMobile, patch, pathname]);
}
