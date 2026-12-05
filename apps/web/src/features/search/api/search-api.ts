import type { SearchMode, SearchRequest, SearchSort, SearchSourceType } from '@nodus/contracts';

import { SEARCH_PAGE_SIZE, useSearchHits } from '../../../shared/api/search.js';
import { localIsoDay } from '../../../shared/lib/local-day.js';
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
 * Собирает wire-запрос поиска: `mode=semantic` запрашивает весь топ-25 реранкера,
 * а `period` переводится в `from` по локальному календарному дню (`day` = сегодня, #1264).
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
  const period = params.period ?? 'any';
  if (period !== 'any') {
    const boundary = new Date();
    boundary.setDate(boundary.getDate() - SEARCH_PERIOD_DAYS[period]);
    const from = localIsoDay(boundary);
    if (from) request.from = from;
  }
  return request;
}

/**
 * Выдача окна поиска (Ctrl+K). Условный `placeholderData` в `useSearchHits` удерживает
 * прошлую выдачу во время активного ввода и сбрасывает её при очистке поля (`q.length < 2`).
 */
export function useSearchResults(params: SearchParams) {
  const request = searchRequestOf(params);
  return useSearchHits(request, { enabled: request.q.length >= 2 });
}
