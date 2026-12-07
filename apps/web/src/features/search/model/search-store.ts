import { create } from 'zustand';
import type { SearchSort, SearchSourceType } from '@nodus/contracts';

/**
 * Состояние единого окна поиска Ctrl+K (#952, #1253, #1259, #1264): центрированное
 * окно с горизонтальной полосой пилюль-фильтров под строкой поиска. «Умный поиск» —
 * одноразовое действие на текущий запрос (живёт локально в `SearchCommand`, а не в
 * глобальном сторе режимов), а последний подтверждённый флаг `semanticAvailable`
 * кешируется здесь на время сессии, чтобы кнопка не мигала при очистке и ошибках.
 * Не персистится: запрос — сессионное намерение; недавние запросы хранятся
 * отдельно в localStorage на пользователя (`search-recent.ts`).
 */
export type SearchPeriod = 'any' | 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Отступ в календарных днях назад для `from` (`day: 0` — локальное «Сегодня», #1264). */
export const SEARCH_PERIOD_DAYS: Record<Exclude<SearchPeriod, 'any'>, number> = {
  day: 0,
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
  /** Кеш доступности умного поиска в текущей сессии (сбрасывается только в `startSearchSession`). */
  semanticAvailable: boolean;
  /** Ctrl+K: открыть окно поиска или закрыть его. */
  toggle: () => void;
  openSearch: (allSources?: boolean) => void;
  close: () => void;
  setQuery: (query: string) => void;
  toggleType: (type: SearchSourceType) => void;
  clearTypes: () => void;
  setProjectId: (projectId: string | null) => void;
  setPeriod: (period: SearchPeriod) => void;
  setSort: (sort: SearchSort) => void;
  setSemanticAvailable: (available: boolean) => void;
  resetFilters: () => void;
}

export const useSearchStore = create<SearchState>()((set) => ({
  open: false,
  query: '',
  types: [],
  projectId: null,
  period: 'any',
  sort: 'relevance',
  semanticAvailable: true,
  // Закрытие сбрасывает строку: повторный Ctrl+K — чистый старт (фильтры сохраняются).
  toggle: () => set((state) => (state.open ? { open: false, query: '' } : { open: true })),
  openSearch: (allSources) =>
    set(
      allSources
        ? { open: true, query: '', types: [], projectId: null, period: 'any', sort: 'relevance' }
        : { open: true },
    ),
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
  setSemanticAvailable: (semanticAvailable) => set({ semanticAvailable }),
  resetFilters: () => set({ types: [], projectId: null, period: 'any', sort: 'relevance' }),
}));
