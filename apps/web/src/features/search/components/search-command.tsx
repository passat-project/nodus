import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SearchHit } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import {
  isAssistantBridgeReady,
  openAssistantWithQueryViaBridge,
} from '../../../shared/lib/assistant-bridge.js';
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
import { useRecentSearches } from '../model/use-recent-searches.js';
import { SearchFilterRail } from './search-filter-rail.js';
import { SearchHeader } from './search-header.js';
import { isConfidentTopHit } from './search-hit-badges.js';
import { SearchHitOption } from './search-hit-row.js';
import { buildAssistantPromptFromHit, SearchPreviewPane } from './search-preview-pane.js';
import {
  SearchDegradedBanner,
  SearchEmptyState,
  SearchErrorState,
  SearchFooter,
  SearchSemanticSkeleton,
  SearchStartState,
} from './search-states.js';

/** Задержка ввода в мгновенном и смысловом режимах (#1253). */
const INSTANT_DEBOUNCE_MS = 200;
const SEMANTIC_DEBOUNCE_MS = 450;

/**
 * Современное центрированное окно корпоративного поиска `Ctrl+K` (#952, #1253):
 * - геометрия `min(1120px, 92vw)` × `min(84vh, 820px)`, обе темы `nodus-ui-style`;
 * - широкая поисковая строка с «вечным курсором» и переключателем «По смыслу (`Ctrl+Enter`)»;
 * - сворачиваемая левая панель выбора источников и Баз знаний (`spaceIds`);
 * - центральная лента с карточкой «Лучшее совпадение» (Top Hit), числовым коэффициентом
 *   `0.00–0.99` (строго в `mode=semantic`) и метками источников (`[стр. N · скан]`, `[голосовое]`…);
 * - сворачиваемая правая панель быстрого предпросмотра с действиями «Открыть» и «Спросить ИИ».
 */
export function SearchCommand() {
  const {
    open,
    close: closeSearch,
    query,
    setQuery,
    mode,
    setMode,
    toggleMode,
    types,
    spaceIds,
    projectId,
    period,
    sort,
    filtersOpen,
    previewOpen,
    toggleFilters,
    togglePreview,
  } = useSearchStore();

  const openHit = useOpenSearchHit();
  const userId = useAuthStore((state) => state.user?.id);
  const recent = useRecentSearches(userId);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [activeIndex, setActiveIndex] = useState(0);
  // Мгновенный запуск смыслового запроса по `Ctrl+Enter` / кнопке без ожидания 450 мс дебаунса.
  const [immediateQuery, setImmediateQuery] = useState<string | null>(null);

  const trimmedQuery = query.trim();
  const debounceMs = mode === 'semantic' ? SEMANTIC_DEBOUNCE_MS : INSTANT_DEBOUNCE_MS;
  const debounced = useDebouncedValue(trimmedQuery, debounceMs);
  const effectiveQuery = immediateQuery === trimmedQuery ? trimmedQuery : debounced;
  const queryReady = searchQueryReady(query);
  const canSearch = queryReady && effectiveQuery.length >= 2;

  const {
    data,
    isFetching,
    isError,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useSearchResults({ q: effectiveQuery, mode, types, spaceIds, projectId, period, sort });

  const hits = queryReady ? searchHits(data) : [];
  const facets = searchFacets(data);
  const hint = searchHint(data);
  const meta = searchMeta(data);
  // До первого ответа считаем semantic доступным (если сервер явно вернул false — выключаем).
  const semanticAvailable = meta.semanticAvailable !== false;
  const showScore = mode === 'semantic' && meta.mode === 'semantic';
  const showDegraded = mode === 'semantic' && meta.degradedToInstant;
  const timeout = error instanceof ApiError && error.code === 'SEARCH_TIMEOUT';
  const showTopHit =
    queryReady && sort === 'relevance' && hits.length > 0 && isConfidentTopHit(hits, meta.mode);
  const showSemanticSkeleton =
    canSearch && mode === 'semantic' && isFetching && meta.mode !== 'semantic';

  const safeIndex = hits.length === 0 ? -1 : Math.min(activeIndex, hits.length - 1);
  const activeHit = safeIndex >= 0 ? (hits[safeIndex] ?? null) : null;
  const activeOptionId = activeHit ? `search-opt-${activeHit.type}-${activeHit.id}` : undefined;
  const filtersActiveCount =
    types.length + spaceIds.length + (projectId ? 1 : 0) + (period !== 'any' ? 1 : 0);

  // Сбрасываем выделение на верхний хит при смене запроса или режима.
  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, mode]);

  // Прокручиваем выделенную стрелками строку в видимую область списка.
  useEffect(() => {
    if (!activeHit) return;
    optionRefs.current
      .get(`${activeHit.type}:${activeHit.id}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeHit]);

  function activateSemantic() {
    if (!semanticAvailable) return;
    setImmediateQuery(trimmedQuery);
    setMode('semantic');
  }

  function handleToggleMode() {
    if (!semanticAvailable) return;
    if (mode === 'instant') {
      activateSemantic();
    } else {
      setImmediateQuery(null);
      toggleMode();
    }
  }

  function pick(hit: SearchHit) {
    recent.push(query);
    openHit(hit);
  }

  function askAssistant(hit: SearchHit) {
    const prompt = buildAssistantPromptFromHit(query, hit);
    recent.push(query);
    closeSearch();
    openAssistantWithQueryViaBridge(prompt);
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      handleToggleMode();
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

  const renderHitOption = (hit: SearchHit, index: number, featured: boolean) => {
    const key = `${hit.type}:${hit.id}`;
    return (
      <SearchHitOption
        key={key}
        hit={hit}
        selected={index === safeIndex}
        showScore={showScore}
        featured={featured}
        optionRef={(el) => {
          if (el) optionRefs.current.set(key, el);
          else optionRefs.current.delete(key);
        }}
        onHover={() => setActiveIndex(index)}
        onSelect={() => pick(hit)}
      />
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeSearch())}>
      <DialogContent
        showCloseButton={false}
        className={cn(
          'frame-shadow flex h-[min(84vh,820px)] min-h-[440px] w-[min(1120px,92vw)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border bg-popover p-0 text-popover-foreground transition-[border-color,box-shadow] sm:max-w-[min(1120px,92vw)]',
          mode === 'semantic' ? 'border-primary/50 ring-1 ring-primary/35' : 'border-border',
        )}
      >
        <DialogTitle className="sr-only">{ui.search.title}</DialogTitle>

        {/* Сохраняем data-slot="command" внутри DialogContent для совместимости с e2e-селекторами (#952). */}
        <div data-slot="command" className="flex min-h-0 flex-1 flex-col">
          <SearchHeader
            open={open}
            inputRef={inputRef}
            query={query}
            mode={mode}
            semanticAvailable={semanticAvailable}
            isFetching={isFetching}
            filtersOpen={filtersOpen}
            filtersActiveCount={filtersActiveCount}
            previewOpen={previewOpen}
            activeOptionId={activeOptionId}
            onQueryChange={(value) => {
              setImmediateQuery(null);
              setQuery(value);
            }}
            onKeyDown={handleInputKeyDown}
            onToggleMode={handleToggleMode}
            onToggleFilters={toggleFilters}
            onTogglePreview={togglePreview}
            onClearOrClose={() => (trimmedQuery !== '' ? setQuery('') : closeSearch())}
          />

          {showDegraded ? <SearchDegradedBanner /> : null}

          <div className="flex min-h-0 flex-1 overflow-hidden">
            {filtersOpen ? <SearchFilterRail facets={facets} /> : null}

            <div
              id="search-results-listbox"
              role="listbox"
              aria-label={ui.search.resultsHeading}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-2"
            >
              {trimmedQuery === '' ? (
                <SearchStartState
                  recentItems={recent.items}
                  semanticAvailable={semanticAvailable}
                  onPickRecent={setQuery}
                />
              ) : null}

              {trimmedQuery.length === 1 ? (
                <p className="px-4 py-10 text-center text-[14px] text-muted-foreground">
                  {ui.search.emptyHint}
                </p>
              ) : null}

              {showSemanticSkeleton ? <SearchSemanticSkeleton /> : null}

              {canSearch && isError ? (
                <SearchErrorState timeout={timeout} onRetry={() => void refetch()} />
              ) : null}

              {canSearch && !isError && !isFetching && hits.length === 0 ? (
                <SearchEmptyState
                  hint={hint}
                  canOfferSemantic={mode === 'instant' && semanticAvailable}
                  onTrySemantic={activateSemantic}
                />
              ) : null}

              {!isError && !showSemanticSkeleton && hits.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {showTopHit ? (
                    <div className="mb-2 flex flex-col gap-1.5 px-1 pt-0.5">
                      <span className="px-1.5 text-[11px] font-semibold tracking-[0.08em] text-primary uppercase">
                        {ui.search.topHit}
                      </span>
                      {renderHitOption(hits[0]!, 0, true)}
                    </div>
                  ) : null}

                  {showTopHit && hits.length > 1 ? (
                    <span className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                      {ui.search.resultsHeading}
                    </span>
                  ) : null}

                  {hits
                    .slice(showTopHit ? 1 : 0)
                    .map((hit, idx) => renderHitOption(hit, showTopHit ? idx + 1 : idx, false))}

                  {hasNextPage ? (
                    <div className="pt-2 pb-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="w-full text-[13px] text-muted-foreground hover:text-foreground"
                        disabled={isFetchingNextPage}
                        onClick={() => void fetchNextPage()}
                      >
                        {ui.search.showMore}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {previewOpen ? (
              <SearchPreviewPane
                hit={activeHit}
                query={query}
                showScore={showScore}
                assistantReady={isAssistantBridgeReady()}
                onOpen={pick}
                onAskAssistant={askAssistant}
              />
            ) : null}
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
