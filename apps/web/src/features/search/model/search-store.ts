import { create } from 'zustand';
import type { SearchSort, SearchSourceType } from '@nodus/contracts';

/**
 * Состояние единого окна поиска Ctrl+K (#952, #1253, #1259): крупный центр поиска
 * с постоянной панелью фильтров слева. «Умный поиск» — одноразовое действие на
 * текущий запрос (живёт в `useSmartSearch`, а не в глобальном сторе режимов).
 * Не персистится: запрос — сессионное намерение; недавние запросы хранятся
 * отдельно в localStorage на пользователя (`search-recent.ts`).
 */
export type SearchPeriod = 'any' | 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Дни периода для `from` (фильтр по дате создания источника). */
export const SEARCH_PERIOD_DAYS: Record<Exclude<SearchPeriod, 'any'>, number> = {
  day: 1,
  week: 7,
  month: 30,
  quarter: 90,
  year: 365,
};

interface SearchState {
  open: boolean;
  /** Сессионное намерение: закрытие окна очищает строку. */
  query: string;
  /** Пусто — все включённые типы (типы выключенных модулей сервер не отдаёт). */
  types: SearchSourceType[];
  projectId: string | null;
  period: SearchPeriod;
  sort: SearchSort;
  /** Ctrl+K: открыть окно поиска или закрыть его. */
  toggle: () => void;
  openSearch: () => void;
  close: () => void;
  setQuery: (query: string) => void;
  toggleType: (type: SearchSourceType) => void;
  clearTypes: () => void;
  setProjectId: (projectId: string | null) => void;
  setPeriod: (period: SearchPeriod) => void;
  setSort: (sort: SearchSort) => void;
  resetFilters: () => void;
}

export const useSearchStore = create<SearchState>()((set) => ({
  open: false,
  query: '',
  types: [],
  projectId: null,
  period: 'any',
  sort: 'relevance',
  // Закрытие сбрасывает строку: повторный Ctrl+K — чистый старт (фильтры сохраняются).
  toggle: () => set((state) => (state.open ? { open: false, query: '' } : { open: true })),
  openSearch: () => set({ open: true }),
  close: () => set({ open: false, query: '' }),
  setQuery: (query) => set({ query }),
  toggleType: (type) =>
    set((state) => ({
      types: state.types.includes(type)
        ? state.types.filter((item) => item !== type)
        : [...state.types, type],
    })),
  clearTypes: () => set({ types: [] }),
  setProjectId: (projectId) => set({ projectId }),
  setPeriod: (period) => set({ period }),
  setSort: (sort) => set({ sort }),
  resetFilters: () => set({ types: [], projectId: null, period: 'any', sort: 'relevance' }),
}));
