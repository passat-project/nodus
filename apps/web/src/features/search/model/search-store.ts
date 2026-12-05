import { create } from 'zustand';
import type { SearchMode, SearchSort, SearchSourceType } from '@nodus/contracts';

/**
 * Состояние единого окна поиска Ctrl+K (#952, #1253): крупный центр поиска с
 * двухскоростным режимом (`instant` ↔ `semantic`), сворачиваемой панелью
 * источников и Баз знаний (`spaceIds`) слева и предпросмотром справа.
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
  /** Режим выдачи: мгновенный по умолчанию, смысловой по `Ctrl+Enter` / кнопке. */
  mode: SearchMode;
  /** Пусто — все включённые типы (типы выключенных модулей сервер не отдаёт). */
  types: SearchSourceType[];
  /** Сужение поиска по конкретным Базам знаний (корпоративным и проектным). */
  spaceIds: string[];
  projectId: string | null;
  period: SearchPeriod;
  sort: SearchSort;
  /** Сворачиваемость левой панели фильтров и правой панели предпросмотра. */
  filtersOpen: boolean;
  previewOpen: boolean;
  /** Ctrl+K: открыть окно поиска или закрыть его. */
  toggle: () => void;
  openSearch: () => void;
  close: () => void;
  setQuery: (query: string) => void;
  setMode: (mode: SearchMode) => void;
  toggleMode: () => void;
  toggleType: (type: SearchSourceType) => void;
  clearTypes: () => void;
  toggleSpaceId: (spaceId: string) => void;
  clearSpaceIds: () => void;
  setProjectId: (projectId: string | null) => void;
  setPeriod: (period: SearchPeriod) => void;
  setSort: (sort: SearchSort) => void;
  toggleFilters: () => void;
  togglePreview: () => void;
  resetFilters: () => void;
}

export const useSearchStore = create<SearchState>()((set) => ({
  open: false,
  query: '',
  mode: 'instant',
  types: [],
  spaceIds: [],
  projectId: null,
  period: 'any',
  sort: 'relevance',
  filtersOpen: true,
  previewOpen: true,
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
    set((state) => {
      const nextTypes = state.types.includes(type)
        ? state.types.filter((item) => item !== type)
        : [...state.types, type];
      // При снятии фильтра с `kb_page` (когда выбраны другие типы) сбрасываем `spaceIds`,
      // чтобы не получить противоречивую комбинацию `types=task&spaceIds=...`.
      const dropSpaces = nextTypes.length > 0 && !nextTypes.includes('kb_page');
      return { types: nextTypes, ...(dropSpaces ? { spaceIds: [] } : {}) };
    }),
  clearTypes: () => set({ types: [], spaceIds: [] }),
  toggleSpaceId: (spaceId) =>
    set((state) => ({
      spaceIds: state.spaceIds.includes(spaceId)
        ? state.spaceIds.filter((item) => item !== spaceId)
        : [...state.spaceIds, spaceId],
    })),
  clearSpaceIds: () => set({ spaceIds: [] }),
  setProjectId: (projectId) => set({ projectId }),
  setPeriod: (period) => set({ period }),
  setSort: (sort) => set({ sort }),
  toggleFilters: () => set((state) => ({ filtersOpen: !state.filtersOpen })),
  togglePreview: () => set((state) => ({ previewOpen: !state.previewOpen })),
  resetFilters: () =>
    set({ types: [], spaceIds: [], projectId: null, period: 'any', sort: 'relevance' }),
}));
