import { create } from 'zustand';
import type { SearchMode, SearchSort, SearchSourceType } from '@nodus/contracts';

/**
 * Состояние единого окна поиска Ctrl+K (#952, #1253, #1259): крупный центр поиска с
 * двухскоростным режимом (`instant` ↔ `semantic`, авто-подхват на 0 совпадениях) и
 * постоянной панелью фильтров слева.
 * Не персистится: запрос и режим — сессионное намерение; недавние запросы
 * хранятся отдельно в localStorage на пользователя (`search-recent.ts`).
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
  /** Сессионное намерение: закрытие окна очищает строку и возвращает `instant`. */
  query: string;
  /** Режим выдачи: мгновенный по умолчанию, смысловой по `Ctrl+Enter`/кнопке или при 0 хитах. */
  mode: SearchMode;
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
  setMode: (mode: SearchMode) => void;
  toggleMode: () => void;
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
  mode: 'instant',
  types: [],
  projectId: null,
  period: 'any',
  sort: 'relevance',
  // Закрытие сбрасывает строку и смысловой режим: повторный Ctrl+K — чистый
  // мгновенный старт (фильтры остаются видимыми в панели).
  toggle: () =>
    set((state) => (state.open ? { open: false, query: '', mode: 'instant' } : { open: true })),
  openSearch: () => set({ open: true }),
  close: () => set({ open: false, query: '', mode: 'instant' }),
  setQuery: (query) => set({ query }),
  setMode: (mode) => set({ mode }),
  toggleMode: () => set((state) => ({ mode: state.mode === 'semantic' ? 'instant' : 'semantic' })),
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
