import { useState } from 'react';
import type { SearchMode } from '@nodus/contracts';

import {
  searchFacets,
  searchHint,
  searchHits,
  searchMeta,
  useSearchResults,
} from '../api/search-api.js';
import { useStableSemanticFacets } from './use-smart-search.js';
import type { useSearchStore } from './search-store.js';

type SearchState = ReturnType<typeof useSearchStore.getState>;

/**
 * Счётчик циклов поиска (W11-13, #1709): инкрементируется при закрытии окна или очистке поля,
 * чтобы старая выдача предыдущего цикла никогда не всплывала через `placeholderData`.
 */
export function useSearchCycle(open: boolean, queryReady: boolean): number {
  const [cycle, setCycle] = useState(0);
  const [prev, setPrev] = useState({ open, queryReady });
  if (prev.open !== open || prev.queryReady !== queryReady) {
    const closed = prev.open && !open;
    const cleared = prev.queryReady && !queryReady;
    setPrev({ open, queryReady });
    if (closed || cleared) setCycle((c) => c + 1);
  }
  return cycle;
}

/** Выдача окна поиска: запрос, хиты, фасеты (стабильные для Умного поиска) и мета ответа. */
export function useSearchCommandResults({
  open,
  queryReady,
  canSearch,
  effectiveQuery,
  activeMode,
  types,
  projectId,
  period,
  sort,
  userId,
  searchCycle,
}: {
  open: boolean;
  queryReady: boolean;
  canSearch: boolean;
  effectiveQuery: string;
  activeMode: SearchMode;
  types: SearchState['types'];
  projectId: SearchState['projectId'] | undefined;
  period: SearchState['period'];
  sort: SearchState['sort'];
  userId: string | undefined;
  /** Номер цикла поиска для сброса `placeholderData` после закрытия окна или очистки поля. */
  searchCycle?: number;
}) {
  const result = useSearchResults(
    {
      q: effectiveQuery,
      mode: activeMode,
      types,
      projectId: projectId,
      period,
      sort,
    },
    {
      enabled: open && queryReady && canSearch,
      ...(searchCycle !== undefined ? { cycle: searchCycle } : {}),
    },
  );
  const { data, isFetching, isPlaceholderData, isError } = result;

  const hits = canSearch ? searchHits(data) : [];
  const rawFacets = canSearch ? searchFacets(data) : {};
  const hint = canSearch ? searchHint(data) : null;
  const meta = searchMeta(canSearch ? data : undefined);
  const facets = useStableSemanticFacets({
    open,
    scopeKey: `${userId ?? ''}\0${effectiveQuery}\0${projectId ?? ''}\0${period}`,
    activeMode,
    responseMode: meta.mode,
    isPlaceholderData,
    types,
    facets: rawFacets,
    canCapture:
      canSearch &&
      !isFetching &&
      !isPlaceholderData &&
      !isError &&
      activeMode === 'semantic' &&
      meta.mode === 'semantic' &&
      types.length === 0,
  });
  return { result, hits, hint, meta, facets };
}
