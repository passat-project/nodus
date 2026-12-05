import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SearchHit, SearchMode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import {
  searchFacets,
  searchHint,
  searchHits,
  searchMeta,
  useSearchResults,
} from '../api/search-api.js';
import { useOpenSearchHit } from '../lib/open-result.js';
import { searchQueryReady } from '../lib/search-state.js';
import { useSearchStore } from '../model/search-store.js';
import {
  SMART_SKELETON_DELAY_MS,
  useAutoSmartSearch,
  useDelayedFlag,
} from '../model/use-smart-search.js';
import { useRecentSearches } from '../model/use-recent-searches.js';
import { SearchFilterRail } from './search-filter-rail.js';
import { SearchHeader } from './search-header.js';
import { isConfidentTopHit } from './search-hit-badges.js';
import { SearchResultsList } from './search-results-list.js';
import { SearchDegradedBanner, SearchFooter } from './search-states.js';

/** Задержка дебаунса обычного быстрого поиска при вводе (#1253). */
const INSTANT_DEBOUNCE_MS = 200;

/**
 * Современное центрированное окно корпоративного поиска `Ctrl+K` (#952, #1253, #1259):
 * - геометрия `min(1120px, 92vw)` × `min(84vh, 820px)`, обе темы `nodus-ui-style`;
 * - спокойная поисковая строка с «вечным курсором» и кнопкой действия «Умный поиск»
 *   (неактивна до ввода запроса, без повторения `Ctrl+Enter` в кнопке);
 * - постоянная левая панель выбора источников, канонического `ProjectPicker`, периода и сортировки;
 * - мгновенный поиск при наборе + тихий немерцающий авто-подхват умного поиска на 0 хитах;
 * - ровный вертикальный столбец коэффициентов `0.00–0.99` и стабильная высота строк без прыжков.
 */
export function SearchCommand() {
  const store = useSearchStore();
  const { open, close: closeSearch, query, types, projectId, period, sort } = store;

  const openHit = useOpenSearchHit();
  const userId = useAuthStore((state) => state.user?.id);
  const recent = useRecentSearches(userId);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [activeIndex, setActiveIndex] = useState(0);
  const [immediateQuery, setImmediateQuery] = useState<string | null>(null);
  /** Запрос, для которого запущен умный поиск (кнопкой/Ctrl+Enter или тихим авто-подхватом). */
  const [smartQuery, setSmartQuery] = useState<string | null>(null);
  /** Запрос, для которого пользователь нажал «Умный поиск» вручную. */
  const [manualSmartQuery, setManualSmartQuery] = useState<string | null>(null);

  const trimmedQuery = query.trim();
  const debounced = useDebouncedValue(trimmedQuery, INSTANT_DEBOUNCE_MS);
  const effectiveQuery = immediateQuery === trimmedQuery ? trimmedQuery : debounced;
  const queryReady = searchQueryReady(query);
  const canSearch = queryReady && effectiveQuery.length >= 2;
  const isSmartForCurrent =
    smartQuery !== null && smartQuery === trimmedQuery && trimmedQuery.length >= 2;
  const isManualSmart =
    manualSmartQuery !== null && manualSmartQuery === trimmedQuery && trimmedQuery.length >= 2;
  const activeMode: SearchMode = isSmartForCurrent ? 'semantic' : 'instant';
  const currentSearchKey = `${effectiveQuery}|${types.join(',')}|${projectId ?? ''}|${period}|${sort}`;

  const {
    data,
    isFetching,
    isError,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useSearchResults({ q: effectiveQuery, mode: activeMode, types, projectId, period, sort });

  const hits = queryReady ? searchHits(data) : [];
  const facets = searchFacets(data);
  const hint = searchHint(data);
  const meta = searchMeta(data);
  const semanticAvailable = meta.semanticAvailable !== false;
  const canRunSmart = semanticAvailable && trimmedQuery.length >= 2;
  const showScore = isSmartForCurrent && meta.mode === 'semantic';
  const showDegraded = isSmartForCurrent && meta.degradedToInstant;
  const timeout = error instanceof ApiError && error.code === 'SEARCH_TIMEOUT';
  const showTopHit =
    queryReady && sort === 'relevance' && hits.length > 0 && isConfidentTopHit(hits, meta.mode);

  // Скелетон умного поиска показываем только при ручном запуске дольше 300 мс (без однокадровых вспышек).
  const manualSmartLoading = canSearch && isManualSmart && isFetching && meta.mode !== 'semantic';
  const showSemanticSkeleton = useDelayedFlag(manualSmartLoading, SMART_SKELETON_DELAY_MS);
  const smartButtonActive = (showScore && hits.length > 0) || manualSmartLoading;

  // При пустой выдаче и фоновой автопроверке (или продолжении ввода) оставляем «Ничего не найдено» без мерцания.
  const backgroundAutoCheck = isSmartForCurrent && !isManualSmart && isFetching;
  const showEmptyState =
    canSearch &&
    !isError &&
    !showSemanticSkeleton &&
    hits.length === 0 &&
    (!isFetching || backgroundAutoCheck || effectiveQuery !== trimmedQuery);

  const autoSmart = useAutoSmartSearch({
    open,
    isSmartForCurrent,
    trimmedQuery,
    effectiveQuery,
    canSearch,
    semanticAvailable,
    isFetching,
    isError,
    hitsCount: hits.length,
    hint,
    currentSearchKey,
    onAutoTrigger: (q) => {
      setSmartQuery(q);
      setImmediateQuery(q);
    },
  });

  const safeIndex = hits.length === 0 ? -1 : Math.min(activeIndex, hits.length - 1);
  const activeHit = safeIndex >= 0 ? (hits[safeIndex] ?? null) : null;
  const activeOptionId = activeHit ? `search-opt-${activeHit.type}-${activeHit.id}` : undefined;

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, activeMode]);

  useEffect(() => {
    if (!open) {
      setSmartQuery(null);
      setManualSmartQuery(null);
      setImmediateQuery(null);
    }
  }, [open]);

  useEffect(() => {
    if (!activeHit) return;
    optionRefs.current
      .get(`${activeHit.type}:${activeHit.id}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeHit]);

  /** Явный запуск умного поиска по текущему введённому запросу (кнопка или `Ctrl+Enter`). */
  function runSmartSearch() {
    if (!canRunSmart) return;
    autoSmart.markTried(currentSearchKey);
    setManualSmartQuery(trimmedQuery);
    setSmartQuery(trimmedQuery);
    setImmediateQuery(trimmedQuery);
  }

  /** Любая правка текста возвращает обычный мгновенный поиск без мигания кнопки. */
  function handleQueryChange(value: string) {
    setImmediateQuery(null);
    setSmartQuery(null);
    setManualSmartQuery(null);
    store.setQuery(value);
  }

  function handleClearOrClose() {
    if (trimmedQuery !== '') handleQueryChange('');
    else closeSearch();
  }

  function pick(hit: SearchHit) {
    recent.push(query);
    openHit(hit);
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      runSmartSearch();
      return;
    }
    if (event.key === 'ArrowDown') {
      if (hits.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % hits.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      if (hits.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? hits.length - 1 : prev - 1));
      return;
    }
    if (event.key === 'Enter' && activeHit) {
      event.preventDefault();
      pick(activeHit);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeSearch())}>
      <DialogContent
        showCloseButton={false}
        className="frame-shadow flex h-[min(84vh,820px)] min-h-[440px] w-[min(1120px,92vw)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border border-border bg-popover p-0 text-popover-foreground sm:max-w-[min(1120px,92vw)]"
      >
        <DialogTitle className="sr-only">{ui.search.title}</DialogTitle>

        {/* Сохраняем data-slot="command" внутри DialogContent для совместимости с e2e-селекторами (#952). */}
        <div data-slot="command" className="flex min-h-0 flex-1 flex-col">
          <SearchHeader
            open={open}
            inputRef={inputRef}
            query={query}
            semanticAvailable={semanticAvailable}
            canRunSmart={canRunSmart}
            smartActive={smartButtonActive}
            smartLoading={manualSmartLoading}
            isFetching={isFetching && !backgroundAutoCheck}
            activeOptionId={activeOptionId}
            onQueryChange={handleQueryChange}
            onKeyDown={handleInputKeyDown}
            onRunSmartSearch={runSmartSearch}
            onClearOrClose={handleClearOrClose}
          />

          {showDegraded ? <SearchDegradedBanner /> : null}

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <SearchFilterRail facets={facets} />

            <SearchResultsList
              trimmedQuery={trimmedQuery}
              canSearch={canSearch}
              isError={isError}
              timeout={timeout}
              showSemanticSkeleton={showSemanticSkeleton}
              showEmptyState={showEmptyState}
              showTopHit={showTopHit}
              showScore={showScore}
              hits={hits}
              hint={hint}
              recentItems={recent.items}
              safeIndex={safeIndex}
              hasNextPage={Boolean(hasNextPage)}
              isFetchingNextPage={isFetchingNextPage}
              setOptionRef={(key, el) => {
                if (el) optionRefs.current.set(key, el);
                else optionRefs.current.delete(key);
              }}
              onPickRecent={handleQueryChange}
              onRetry={() => void refetch()}
              onHoverIndex={setActiveIndex}
              onSelectHit={pick}
              onFetchNextPage={() => void fetchNextPage()}
            />
          </div>

          <SearchFooter
            semanticAvailable={semanticAvailable}
            total={meta.total}
            totalCapped={meta.totalCapped}
            tookMs={meta.tookMs}
            hasQuery={canSearch && !isError}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
