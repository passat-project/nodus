import type { SearchMode, SearchRequest, SearchSort, SearchSourceType } from '@nodus/contracts';

import { SEARCH_PAGE_SIZE, useSearchHits } from '../../../shared/api/search.js';
import { SEARCH_PERIOD_DAYS, type SearchPeriod } from '../model/search-store.js';

/** Выдача поиска и чистые помощники — общий слой `shared/api/search` (#956):
 *  панель сообщений открытого чата использует те же ключи и формат запроса.
 *  Здесь остаётся только специфика окна: `period` → `from` и `SearchParams`. */
export {
  SEARCH_PAGE_SIZE,
  searchFacets,
  searchHint,
  searchHits,
  searchKeys,
  searchMeta,
  searchPath,
} from '../../../shared/api/search.js';

/** Размер страницы умного поиска (#1264): забираем весь топ-25 реранкера за 1 GPU-запрос без второй страницы. */
export const SEARCH_SEMANTIC_PAGE_SIZE = 25;

/** Параметры окна поиска (стор) → запрос API. */
export interface SearchParams {
  q: string;
  mode?: SearchMode;
  types?: SearchSourceType[];
  spaceIds?: string[];
  projectId?: string | null;
  period?: SearchPeriod;
  sort?: SearchSort;
}

/**
 * Переводит пресет периода (`day`/`week`/…) в ISO-момент локальной полуночи в UTC (#1264):
 * в UTC+N с 00:00 до 02:59 фильтр «Сегодня» (`day`) начинает отсчёт ровно от локального
 * начала дня, а не от UTC-полуночи.
 */
export function periodToFrom(period: SearchPeriod, now = new Date()): string | undefined {
  if (period === 'any') return undefined;
  const days = SEARCH_PERIOD_DAYS[period];
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).toISOString();
}

/**
 * Собирает wire-запрос поиска: `mode=semantic` запрашивает весь топ-25 реранкера,
 * а `period` переводится в ISO-момент локальной полуночи (`day` = сегодня, #1264).
 */
export function searchRequestOf(params: SearchParams): SearchRequest {
  const mode = params.mode ?? 'instant';
  const request: SearchRequest = {
    q: params.q.trim(),
    mode,
    sort: params.sort ?? 'relevance',
    limit: mode === 'semantic' ? SEARCH_SEMANTIC_PAGE_SIZE : SEARCH_PAGE_SIZE,
  };
  if (params.types && params.types.length > 0) request.types = params.types;
  if (params.spaceIds && params.spaceIds.length > 0) request.spaceIds = params.spaceIds;
  if (params.projectId) request.projectId = params.projectId;
  const from = periodToFrom(params.period ?? 'any');
  if (from) request.from = from;
  return request;
}

/**
 * Выдача окна поиска (Ctrl+K). Условный `placeholderData` в `useSearchHits` удерживает
 * прошлую выдачу во время активного ввода и сбрасывает её при `enabled: false` (закрытие
 * окна или очистка поля `q.length < 2`, #1264) или смене цикла `cycle`.
 */
export function useSearchResults(
  params: SearchParams,
  options?: { enabled?: boolean; cycle?: number },
) {
  const request = searchRequestOf(params);
  return useSearchHits(request, {
    enabled: (options?.enabled ?? true) && request.q.length >= 2,
    ...(options?.cycle !== undefined ? { cycle: options.cycle } : {}),
  });
}
