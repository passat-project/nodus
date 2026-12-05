import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SearchHit, SearchMode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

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
import { SMART_SKELETON_DELAY_MS, useDelayedFlag } from '../model/use-smart-search.js';
import { useRecentSearches } from '../model/use-recent-searches.js';
import { SearchFilterBar } from './search-filter-bar.js';
import { SearchHeader } from './search-header.js';
import { isConfidentTopHit } from './search-hit-badges.js';
import { SearchResultsList } from './search-results-list.js';
import { SearchDegradedBanner, SearchFooter } from './search-states.js';

/** Задержка дебаунса обычного быстрого поиска при вводе (#1253). */
const INSTANT_DEBOUNCE_MS = 200;

/**
 * Современное воздушное окно корпоративного поиска `Ctrl+K` (#952, #1253, #1259, #1264):
 * - цельная геометрия `min(1120px, 94vw)` × `min(78vh, 700px)` без тяжёлого сайдбара;
 * - крупная строка поиска с круглым `×` очистки и кнопкой действия «Умный поиск ✨»;
 * - одна компактная полоса круглых пилюль источников + поповеры «Фильтры» и «Сортировка»;
 * - при вводе текста всегда работает предсказуемый быстрый поиск без мерцаний;
 * - в умном поиске самым правым столбцом идёт строго коэффициент `0.00–0.99`, правее ничего нет.
 */
export function SearchCommand() {
  const {
    open,
    close: closeSearch,
    query,
    types,
    projectId,
    period,
    sort,
    semanticAvailable: cachedSemanticAvailable,
    setSemanticAvailable,
    setQuery,
    resetFilters,
  } = useSearchStore();

  const openHit = useOpenSearchHit();
  const userId = useAuthStore((state) => state.user?.id);
  const recent = useRecentSearches(userId);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  /** Прокручиваем строку в видимую область только при навигации стрелками (не при hover). */
  const keyboardNavRef = useRef(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [immediateQuery, setImmediateQuery] = useState<string | null>(null);
  /** Запрос, для которого пользователь вручную запустил «Умный поиск». */
  const [smartQuery, setSmartQuery] = useState<string | null>(null);

  const trimmedQuery = query.trim();
  const debounced = useDebouncedValue(trimmedQuery, INSTANT_DEBOUNCE_MS);
  const effectiveQuery = immediateQuery === trimmedQuery ? trimmedQuery : debounced;
  const queryReady = searchQueryReady(query);
  const canSearch = queryReady && effectiveQuery.length >= 2;
  const isSmartForCurrent =
    smartQuery !== null && smartQuery === trimmedQuery && trimmedQuery.length >= 2;
  const activeMode: SearchMode = isSmartForCurrent ? 'semantic' : 'instant';

  const result = useSearchResults({
    q: effectiveQuery,
    mode: activeMode,
    types,
    projectId,
    period,
    sort,
  });
  const { data, isFetching, isPlaceholderData, isError, error } = result;

  const hits = canSearch ? searchHits(data) : [];
  const facets = canSearch ? searchFacets(data) : {};
  const hint = canSearch ? searchHint(data) : null;
  const meta = searchMeta(canSearch ? data : undefined);
  const rawSemanticAvailable = meta.semanticAvailable;

  // Кешируем доступность умного поиска на время сессии: при очистке поля или сетевой ошибке
  // кнопка «Умный поиск» не мигает (#1264).
  useEffect(() => {
    if (canSearch && !isError && !isPlaceholderData && rawSemanticAvailable !== undefined) {
      setSemanticAvailable(rawSemanticAvailable);
    }
  }, [canSearch, isError, isPlaceholderData, rawSemanticAvailable, setSemanticAvailable]);

  const semanticAvailable =
    canSearch && !isError && rawSemanticAvailable !== undefined
      ? rawSemanticAvailable
      : cachedSemanticAvailable;
  const canRunSmart = semanticAvailable && trimmedQuery.length >= 2;
  const showScore = isSmartForCurrent && meta.mode === 'semantic';
  const showDegraded = isSmartForCurrent && meta.degradedToInstant;
  const timeout = error instanceof ApiError && error.code === 'SEARCH_TIMEOUT';
  const showTopHit =
    canSearch && sort === 'relevance' && hits.length > 0 && isConfidentTopHit(hits, meta.mode);
  const hasActiveFilters =
    types.length > 0 || projectId !== null || period !== 'any' || sort !== 'relevance';

  // Спиннер и скелетон умного поиска включаются как при первом переходе из instant, так и при
  // смене фильтра внутри semantic (когда данные удерживаются через placeholderData), но только > 300 мс.
  const smartLoading =
    canSearch &&
    isSmartForCurrent &&
    isFetching &&
    (meta.mode !== 'semantic' || Boolean(isPlaceholderData));
  const showInputSpinner = useDelayedFlag(isFetching && !smartLoading, SMART_SKELETON_DELAY_MS);
  const showSmartSpinner = useDelayedFlag(smartLoading, SMART_SKELETON_DELAY_MS);
  const showSemanticSkeleton = showSmartSpinner;
  const smartButtonActive = showScore || smartLoading;

  // Условный placeholderData удерживает прошлый ответ при активном вводе (`data !== undefined`),
  // поэтому «Ничего не найдено» не пропадает и не мерцает между нажатиями клавиш.
  const showEmptyState =
    canSearch &&
    !isError &&
    !showSemanticSkeleton &&
    hits.length === 0 &&
    (data !== undefined || !isFetching);
  // В первые 300 мс smartLoading сохраняем прежний текст подсказки, чтобы экран не прыгал до скелетона.
  const suggestSmart =
    (!isSmartForCurrent || smartLoading) && semanticAvailable && hint !== 'index_empty';

  const hasVisibleHits = !isError && !showSemanticSkeleton && hits.length > 0;
  const safeIndex = hits.length === 0 ? -1 : Math.min(activeIndex, hits.length - 1);
  const activeHit = safeIndex >= 0 ? (hits[safeIndex] ?? null) : null;
  const activeOptionId =
    hasVisibleHits && activeHit ? `search-opt-${activeHit.type}-${activeHit.id}` : undefined;

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, activeMode, types, projectId, period, sort]);

  useEffect(() => {
    if (!open) {
      setSmartQuery(null);
      setImmediateQuery(null);
    }
  }, [open]);

  useEffect(() => {
    if (!activeHit || !keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    optionRefs.current
      .get(`${activeHit.type}:${activeHit.id}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeHit]);

  /** Явный запуск умного поиска по текущему запросу (кнопка или `Ctrl+Enter`); при откате/ошибке — повторный запрос. */
  function runSmartSearch() {
    if (!canRunSmart) return;
    if (isSmartForCurrent && (meta.degradedToInstant || isError)) {
      void result.refetch();
      return;
    }
    setSmartQuery(trimmedQuery);
    setImmediateQuery(trimmedQuery);
  }

  /** Любая правка текста возвращает обычный быстрый поиск. */
  function handleQueryChange(value: string) {
    setImmediateQuery(null);
    setSmartQuery(null);
    setQuery(value);
  }

  /** Клик по недавнему запросу запускает быстрый поиск сразу без ожидания дебаунса и возвращает фокус в поле. */
  function handlePickRecent(value: string) {
    setSmartQuery(null);
    setImmediateQuery(value.trim());
    setQuery(value);
    inputRef.current?.focus();
  }

  /** Очистка поля по кнопке «×» сбрасывает ввод и возвращает фокус в строку поиска. */
  function handleClearQuery() {
    handleQueryChange('');
    inputRef.current?.focus();
  }

  /** Наведение мышью подсвечивает строку без принудительного `scrollIntoView`. */
  function handleHoverIndex(index: number) {
    keyboardNavRef.current = false;
    setActiveIndex(index);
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
      keyboardNavRef.current = true;
      setActiveIndex((prev) => (prev + 1) % hits.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      if (hits.length === 0) return;
      event.preventDefault();
      keyboardNavRef.current = true;
      setActiveIndex((prev) => (prev <= 0 ? hits.length - 1 : prev - 1));
      return;
    }
    if (event.key === 'Enter' && activeHit) {
      event.preventDefault();
      // Не открываем устаревший результат, пока дебаунс или placeholderData не догнали текущий текст.
      if (isPlaceholderData || effectiveQuery !== trimmedQuery) return;
      pick(activeHit);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeSearch())}>
      <DialogContent
        showCloseButton={false}
        data-smart-active={showScore ? 'true' : undefined}
        className={cn(
          'flex h-[min(78vh,700px)] min-h-[min(460px,calc(100dvh-2rem))] w-[min(1120px,94vw)] max-w-none flex-col gap-0 overflow-hidden rounded-[18px] p-0 text-popover-foreground ring-0 transition-[box-shadow,border-color] duration-300 sm:max-w-[min(1120px,94vw)]',
          showScore ? 'search-smart-frame' : 'frame-shadow border border-border bg-popover',
        )}
      >
        <DialogTitle className="sr-only">{ui.search.title}</DialogTitle>

        {/* Сохраняем data-slot="command" внутри DialogContent для совместимости с e2e-селекторами (#952). */}
        <div data-slot="command" className="flex min-h-0 flex-1 flex-col">
          <SearchHeader
            open={open}
            inputRef={inputRef}
            query={query}
            semanticAvailable={semanticAvailable}
            smartActive={smartButtonActive}
            smartLoading={showSmartSpinner}
            showInputSpinner={showInputSpinner}
            expanded={hasVisibleHits}
            activeOptionId={activeOptionId}
            onQueryChange={handleQueryChange}
            onKeyDown={handleInputKeyDown}
            onRunSmartSearch={runSmartSearch}
            onClearQuery={handleClearQuery}
          />

          <SearchFilterBar facets={facets} />

          {showDegraded ? <SearchDegradedBanner /> : null}

          <SearchResultsList
            trimmedQuery={trimmedQuery}
            canSearch={canSearch}
            isError={isError}
            timeout={timeout}
            showSemanticSkeleton={showSemanticSkeleton}
            showEmptyState={showEmptyState}
            suggestSmart={suggestSmart}
            hasActiveFilters={hasActiveFilters}
            showTopHit={showTopHit}
            showScore={showScore}
            hits={hits}
            hint={hint}
            recentItems={recent.items}
            safeIndex={safeIndex}
            hasNextPage={Boolean(result.hasNextPage) && !isPlaceholderData}
            isFetchingNextPage={result.isFetchingNextPage}
            setOptionRef={(key, el) => {
              if (el) optionRefs.current.set(key, el);
              else optionRefs.current.delete(key);
            }}
            onPickRecent={handlePickRecent}
            onResetFilters={resetFilters}
            onRetry={() => void result.refetch()}
            onHoverIndex={handleHoverIndex}
            onSelectHit={pick}
            onFetchNextPage={() => void result.fetchNextPage()}
          />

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
