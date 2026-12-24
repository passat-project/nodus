import type { SearchHint, SearchHit, SearchMode } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { isConfidentTopHit } from '../components/search-hit-badges.js';

/** Метаданные ответа поиска, влияющие на флаги отображения окна. */
export interface SearchCommandMetaFlags {
  mode: SearchMode;
  semanticAvailable?: boolean;
  degradedToInstant?: boolean;
  correctedQuery?: string | null;
}

/**
 * Вычисляет производные флаги отображения окна `SearchCommand` (доступность умного поиска,
 * показ «Лучшего совпадения», скелетона, пустого состояния и баннера раскладки).
 */
export function deriveSearchCommandFlags(
  queryState: {
    canSearch: boolean;
    trimmedQuery: string;
    effectiveQuery: string;
    isSmartForCurrent: boolean;
    hasProjects: boolean;
  },
  store: {
    semanticAvailable: boolean;
    sort: 'relevance' | 'newest';
    projectId: string | null;
    types: readonly string[];
    period: string;
  },
  result: {
    data: unknown;
    isFetching: boolean;
    isPlaceholderData: boolean;
    isError: boolean;
    error: unknown;
  },
  hits: readonly SearchHit[],
  hint: SearchHint | null,
  meta: SearchCommandMetaFlags,
) {
  const semanticAvailable =
    queryState.canSearch && !result.isError && meta.semanticAvailable !== undefined
      ? meta.semanticAvailable
      : store.semanticAvailable;
  const canRunSmart = semanticAvailable && queryState.trimmedQuery.length >= 2;
  const showScore = queryState.isSmartForCurrent && meta.mode === 'semantic';
  const timeout = result.error instanceof ApiError && result.error.code === 'SEARCH_TIMEOUT';
  const showTopHit =
    queryState.canSearch &&
    store.sort === 'relevance' &&
    hits.length > 0 &&
    isConfidentTopHit(hits, meta.mode);
  const hasActiveFilters =
    store.types.length > 0 ||
    (queryState.hasProjects && store.projectId !== null) ||
    store.period !== 'any' ||
    store.sort !== 'relevance';
  const smartLoading =
    queryState.canSearch &&
    queryState.isSmartForCurrent &&
    result.isFetching &&
    (meta.mode !== 'semantic' || Boolean(result.isPlaceholderData));
  const suggestSmart =
    (!queryState.isSmartForCurrent || meta.mode !== 'semantic') &&
    semanticAvailable &&
    hint !== 'index_empty';
  const isFreshResult =
    !result.isPlaceholderData && queryState.effectiveQuery === queryState.trimmedQuery;
  return {
    semanticAvailable,
    canRunSmart,
    showScore,
    timeout,
    showTopHit,
    hasActiveFilters,
    smartLoading,
    suggestSmart,
    isFreshResult,
  };
}
