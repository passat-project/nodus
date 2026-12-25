import { useCallback, useMemo, useState } from 'react';

import { getCurrentUserId } from '../lib/current-user-id.js';
import { listFiltersStorageKey } from './list-filters-storage.js';
import {
  applyListFilters,
  isActiveFilter,
  type ActiveListFilter,
  type FilterState,
} from './list-filters.js';

/** Пресет фильтра (модель Битрикс24): имя + состояние полей. Встроенные
 *  («В работе», «Просрочены»…) — из реестра сущности; пользовательские —
 *  сохраняются локально. «Скрепка» (pinnedId) — применяется по умолчанию. */
export interface FilterPreset {
  id: string;
  name: string;
  state: FilterState;
}

interface StoredView {
  filters: FilterState;
  presets: FilterPreset[];
  pinnedId?: string;
}

function load(storageKey: string): StoredView {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return { filters: {}, presets: [] };
    const parsed = JSON.parse(raw) as {
      filters?: FilterState;
      presets?: (FilterPreset & { pinned?: boolean })[];
      pinnedId?: string;
    };
    const presets = Array.isArray(parsed.presets) ? parsed.presets : [];
    // Миграция v1: «скрепка» жила флагом на пресете → теперь pinnedId.
    const pinnedId = parsed.pinnedId ?? presets.find((p) => p.pinned)?.id;
    return {
      filters: parsed.filters ?? {},
      presets: presets.map(({ id, name, state }) => ({ id, name, state })),
      pinnedId,
    };
  } catch {
    return { filters: {}, presets: [] };
  }
}

/** Прогрев списка и первое открытие обязаны выбрать один и тот же закреплённый фильтр. */
export function initialListView(
  viewKey: string,
  builtinPresets: FilterPreset[],
  userId = getCurrentUserId(),
): StoredView {
  const initial = load(listFiltersStorageKey(userId, viewKey));
  const pinned =
    builtinPresets.find((p) => p.id === initial.pinnedId) ??
    initial.presets.find((p) => p.id === initial.pinnedId);
  return pinned ? { ...initial, filters: pinned.state } : initial;
}

function save(storageKey: string, value: StoredView) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // приватный режим / квота — фильтры просто не запомнятся
  }
}

/** Состояние локального поиска и фильтров списка (память между сессиями, как
 *  ширины колонок и отображаемые поля). Запрос (поиск) — не персистится:
 *  эфемерен по смыслу. При открытии списка закреплённый пресет (встроенный
 *  или сохранённый) применяется по умолчанию, иначе — последние фильтры. */
export function useListToolbar(viewKey: string, builtinPresets: FilterPreset[] = []) {
  // Ключ — на пользователя (AUD-005): сохранённые фильтры одного сотрудника
  // не применяются следующему вошедшему на общем компьютере.
  const storageKey = listFiltersStorageKey(getCurrentUserId(), viewKey);
  const [stored, setStored] = useState(() => initialListView(viewKey, builtinPresets));
  const [activePresetId, setActivePresetId] = useState<string | null>(() => {
    const initial = load(storageKey);
    const hasPinned =
      Boolean(initial.pinnedId) &&
      (builtinPresets.some((p) => p.id === initial.pinnedId) ||
        initial.presets.some((p) => p.id === initial.pinnedId));
    return hasPinned ? (initial.pinnedId ?? null) : null;
  });
  const [query, setQuery] = useState('');

  const update = useCallback(
    (updater: (prev: StoredView) => StoredView) => {
      setStored((prev) => {
        const next = updater(prev);
        save(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const setFilter = useCallback(
    (id: string, value: FilterState[string]) => {
      setActivePresetId(null);
      update((prev) => {
        const filters = { ...prev.filters };
        if (!isActiveFilter(value)) {
          delete filters[id];
        } else {
          filters[id] = value;
        }
        return { ...prev, filters };
      });
    },
    [update],
  );

  /** Применить состояние целиком без привязки к пресету. */
  const setFilters = useCallback(
    (state: FilterState) => {
      setActivePresetId(null);
      update((prev) => ({ ...prev, filters: { ...state } }));
    },
    [update],
  );

  /** Применить встроенный или сохранённый пресет с запоминанием его id для чипа названия (#1873). */
  const applyPreset = useCallback(
    (id: string, state: FilterState) => {
      setActivePresetId(id);
      update((prev) => ({ ...prev, filters: { ...state } }));
    },
    [update],
  );

  const resetAll = useCallback(() => {
    setActivePresetId(null);
    update((prev) => ({ ...prev, filters: {} }));
  }, [update]);

  const savePreset = useCallback(
    (name: string) => {
      const id = crypto.randomUUID();
      setActivePresetId(id);
      update((prev) => ({
        ...prev,
        presets: [...prev.presets, { id, name, state: prev.filters }],
      }));
    },
    [update],
  );

  const deletePreset = useCallback(
    (id: string) => {
      setActivePresetId((prev) => (prev === id ? null : prev));
      update((prev) => ({
        ...prev,
        presets: prev.presets.filter((p) => p.id !== id),
        pinnedId: prev.pinnedId === id ? undefined : prev.pinnedId,
      }));
    },
    [update],
  );

  /** «Скрепка»: единственный закреплённый пресет; повторный клик — открепить. */
  const togglePin = useCallback(
    (id: string) => {
      update((prev) => ({ ...prev, pinnedId: prev.pinnedId === id ? undefined : id }));
    },
    [update],
  );

  return useMemo(
    () => ({
      query,
      setQuery,
      filters: stored.filters,
      setFilter,
      setFilters,
      applyPreset,
      resetAll,
      presets: stored.presets,
      activePresetId,
      pinnedId: stored.pinnedId,
      savePreset,
      deletePreset,
      togglePin,
    }),
    [
      query,
      stored.filters,
      stored.presets,
      activePresetId,
      stored.pinnedId,
      setFilter,
      setFilters,
      applyPreset,
      resetAll,
      savePreset,
      deletePreset,
      togglePin,
    ],
  );
}

type ListToolbarResult = ReturnType<typeof useListToolbar>;
/** Тип состояния тулбара: `applyPreset` и `activePresetId` опциональны для совместимости с `FilterWorkspaceState` и моками. */
export type ListToolbarState = Omit<ListToolbarResult, 'applyPreset' | 'activePresetId'> &
  Partial<Pick<ListToolbarResult, 'applyPreset' | 'activePresetId'>>;

/** Отфильтрованный список потребителя (memo): без фильтра — копия исходного. */
export function useFilteredList<T>(items: readonly T[], filter?: ActiveListFilter<T>): T[] {
  return useMemo(
    () =>
      filter
        ? applyListFilters(items, filter.defs, filter.state, filter.query, filter.searchText)
        : [...items],
    [items, filter],
  );
}
