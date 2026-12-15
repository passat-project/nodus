import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';

import { useCalendarCounters } from '../../../shared/api/calendar-counters.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useResources, useResourceTypes } from '../../../shared/calendar/calendar-queries.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { useResourceWindow } from '../api/use-resource-window.js';
import { buildResourceTimelineGroups, isoToMinskParts } from '../lib/booking-timeline.js';
import {
  parseResourcesView,
  resourcesViewSearch,
  type ResourcesViewState,
} from '../lib/calendar-view-state.js';
import {
  RESOURCE_DEFAULT_VISIBLE_FIELDS,
  RESOURCE_EXCLUDE_FROM_SERVER_TREE,
  RESOURCE_LIST,
  filterResourcesAndBookings,
  normalizeResourceFilterTree,
  parseResourceFilterState,
  resourcePresets,
} from '../lib/resource-filters.js';
import { useResourceFilterDefs } from '../lib/use-resource-filter-defs.js';

/**
 * Состояние экрана «Календарь → Ресурсы» (#470, #1495, #1319):
 * синхронизирует URL (`date`, `scale`), `useFilterWorkspace('calendar.resources')`,
 * загрузку окна `useResourceWindow`, локальный поиск/фильтры и группы Ганта.
 */
export function useResourcesSchedule(search: Record<string, unknown>) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const me = useAuthStore((s) => s.user);
  const today = isoToMinskParts(new Date().toISOString()).date;

  const defaultScale = isMobile ? 'list' : 'day';
  const urlView = useMemo(
    () => parseResourcesView(search, today, defaultScale),
    [search, today, defaultScale],
  );
  const typesQuery = useResourceTypes();
  const resourcesQuery = useResources();
  const catalogTypes = useMemo(() => typesQuery.data ?? [], [typesQuery.data]);
  const catalogResources = useMemo(() => resourcesQuery.data ?? [], [resourcesQuery.data]);
  const showDriverPreset = catalogResources.some((r) => r.ownerUserId === me?.id);
  const filterDefs = useResourceFilterDefs({
    types: catalogTypes,
    resources: catalogResources,
    showDriverPreset,
  });
  // Передаём полный список встроенных пресетов (включая «Мои поездки»), чтобы закрепление скрепкой
  // применялось при повторном входе; отображение списка в панели фильтруется через `visiblePresets`.
  const initialPresets = useMemo(() => resourcePresets(true), []);
  const toolbar = useFilterWorkspace({
    viewKey: RESOURCE_LIST,
    entity: 'resource_booking',
    defs: filterDefs,
    builtinPresets: initialPresets,
    defaultVisibleFields: RESOURCE_DEFAULT_VISIBLE_FIELDS,
    excludeFromServerTree: RESOURCE_EXCLUDE_FROM_SERVER_TREE,
  });
  const serverFilterTree = useMemo(
    () => normalizeResourceFilterTree(toolbar.serverFilter.filterTree),
    [toolbar.serverFilter.filterTree],
  );
  const filterState = useMemo(() => parseResourceFilterState(toolbar.filters), [toolbar.filters]);
  const debouncedQuery = useDebouncedValue(toolbar.query.trim(), 230, { immediateWhenEmpty: true });

  const prevTypeIdRef = useRef<string | null>(filterState.typeId);
  const skipScaleForTypeRef = useRef<string | null>(null);

  // При переходе по прямой ссылке с `?type=` или `?preset=` однократно переносим их в `useListToolbar`,
  // сохраняя явный `?scale=` из ссылки и очищая `type`/`preset` из URL (чтобы сброс фильтра не откатывался по F5).
  const urlSeededRef = useRef(false);
  useEffect(() => {
    if (urlSeededRef.current) return;
    urlSeededRef.current = true;
    if (urlView.typeId || urlView.preset !== 'all') {
      if (urlView.typeId) skipScaleForTypeRef.current = urlView.typeId;
      toolbar.setFilters({
        ...toolbar.filters,
        ...(urlView.typeId ? { typeId: urlView.typeId } : {}),
        ...(urlView.preset !== 'all' ? { scope: urlView.preset } : {}),
      });
      void navigate({
        to: '/calendar',
        replace: true,
        search: (prev) => ({ ...prev, type: undefined, preset: undefined }),
      });
    }
  }, [navigate, toolbar, urlView.preset, urlView.typeId]);

  const target = useMemo<ResourcesViewState>(
    () => ({
      scale: urlView.scale,
      anchor: urlView.anchor,
      typeId: filterState.typeId,
      preset: filterState.preset,
    }),
    [urlView.scale, urlView.anchor, filterState.typeId, filterState.preset],
  );
  const setView = useCallback(
    (patch: Partial<ResourcesViewState>) => {
      // Фильтры (`typeId`, `preset`) хранятся в `useListToolbar`, в URL пишем только `scale` и `date`.
      const next: ResourcesViewState = { ...target, ...patch, typeId: null, preset: 'all' };
      void navigate({
        to: '/calendar',
        replace: true,
        search: (prev) => resourcesViewSearch(prev, next, today, defaultScale),
      });
    },
    [navigate, today, target, defaultScale],
  );

  const schedule = useResourceWindow(target, me?.id, {
    filterTree: serverFilterTree,
    viewId: toolbar.serverFilter.viewId,
  });
  const { view, timeline, types, resources, bookings } = schedule;

  // При выборе конкретного типа ресурса в фильтре переключаем масштаб на `defaultScale` типа (если не list).
  useEffect(() => {
    if (prevTypeIdRef.current === filterState.typeId) return;
    prevTypeIdRef.current = filterState.typeId;
    if (skipScaleForTypeRef.current === filterState.typeId) {
      skipScaleForTypeRef.current = null;
      return;
    }
    skipScaleForTypeRef.current = null;
    if (!filterState.typeId || urlView.scale === 'list') return;
    const picked = types.find((item) => item.id === filterState.typeId);
    if (picked && picked.defaultScale !== urlView.scale) {
      setView({ scale: picked.defaultScale });
    }
  }, [filterState.typeId, setView, types, urlView.scale]);

  const canManageAny = types.some((item) => item.viewer.canManageResources);
  const canBookAny = types.some((item) => item.viewer.canBook);
  const visiblePresets = useMemo(() => resourcePresets(showDriverPreset), [showDriverPreset]);
  const { data: counters } = useCalendarCounters();
  const canReviewRequests = counters?.canReviewRequests === true;

  const hasBookingServerFilter = Boolean(serverFilterTree) || Boolean(toolbar.serverFilter.viewId);
  const filtered = useMemo(
    () =>
      filterResourcesAndBookings({
        types,
        resources,
        bookings,
        query: debouncedQuery,
        typeId: view.typeId,
        status: filterState.status,
        ownerUserId: filterState.ownerUserId,
        hideEmptyResources: hasBookingServerFilter && !view.typeId && !filterState.ownerUserId,
      }),
    [
      types,
      resources,
      bookings,
      debouncedQuery,
      view.typeId,
      filterState.status,
      filterState.ownerUserId,
      hasBookingServerFilter,
    ],
  );
  const isFiltered =
    debouncedQuery.length > 0 ||
    view.typeId !== null ||
    view.preset !== 'all' ||
    filterState.status !== null ||
    filterState.ownerUserId !== null ||
    hasBookingServerFilter;

  const groups = useMemo(
    () =>
      buildResourceTimelineGroups({
        types,
        resources: filtered.resources,
        bookings: filtered.bookings,
        timeline,
        today,
        selectedTypeId: view.typeId,
      }),
    [types, filtered.resources, filtered.bookings, timeline, today, view.typeId],
  );

  return {
    today,
    toolbar,
    filterDefs,
    visiblePresets,
    schedule,
    setView,
    canManageAny,
    canBookAny,
    showDriverPreset,
    canReviewRequests,
    requestsUnread: counters?.requests,
    filtered,
    isFiltered,
    groups,
  };
}
