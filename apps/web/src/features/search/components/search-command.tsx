import { useEffect, useRef, useState } from 'react';
import type { SearchHit, SearchMode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useSearchCommandResults, useSearchCycle } from '../model/use-search-command-results.js';
import { useOpenSearchHit } from '../lib/open-result.js';
import { searchQueryReady } from '../lib/search-state.js';
import { handleSearchInputKey } from '../lib/search-input-keys.js';
import { useSearchStore } from '../model/search-store.js';
import { SMART_SKELETON_DELAY_MS, useDelayedFlag } from '../model/use-smart-search.js';
import { useRecentSearches } from '../model/use-recent-searches.js';
import { SearchFilterBar } from './search-filter-bar.js';
import { MobileSmartSearchChip } from './mobile-search-controls.js';
import { SearchHeader } from './search-header.js';
import { isConfidentTopHit } from './search-hit-badges.js';
import { SearchResultsList } from './search-results-list.js';
import { SearchDegradedBanner, SearchFooter } from './search-states.js';

/** Задержка дебаунса обычного быстрого поиска при вводе (#1253). */
const INSTANT_DEBOUNCE_MS = 200;

/**
 * Современное воздушное окно корпоративного поиска `Ctrl+K` (#952, #1253, #1259, #1264, #1269):
 * - цельная геометрия `min(calc(660px + 18.5rem), 94vw)` × `min(78vh, 700px)` без тяжёлого сайдбара (учитывает фиксированную в px типографику и rem-отступы под `--ui-scale`, чтобы ряд пилюль и «Сортировка» выравнивались ровно по кнопке «Умный поиск»);
 * - крупная строка поиска с круглым `×` очистки и кнопкой действия «Умный поиск ✨»;
 * - одна компактная полоса круглых пилюль источников + поповеры «Фильтры» и «Сортировка»;
 * - при вводе текста всегда работает предсказуемый быстрый поиск без мерцаний;
 * - в умном поиске самым правым столбцом идёт строго коэффициент `0.00–0.99`, правее ничего нет.
 */
export function SearchCommand({
  mobileLayer,
}: { mobileLayer?: { visible: boolean; close: () => void } } = {}) {
  const isMobile = useIsMobile();
  const {
    open: storeOpen,
    close: closeStore,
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

  const open = mobileLayer?.visible ?? storeOpen;
  const closeSearch = mobileLayer?.close ?? closeStore;
  const openHit = useOpenSearchHit(!mobileLayer);
  const userId = useAuthStore((state) => state.user?.id);
  const userModules = useAuthStore((state) => state.user?.modules);
  const hasProjects = projectsAvailable('search', userModules);
  // При отключённом модуле «Проекты» скрытый `projectId` не фильтрует выдачу (#1264).
  const effectiveProjectId = hasProjects ? projectId : undefined;
  const recent = useRecentSearches(userId);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  /** Прокручиваем строку в видимую область только при навигации стрелками (не при hover). */
  const keyboardNavRef = useRef(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [immediateQuery, setImmediateQuery] = useState<string | null>(null);
  /** Запрос, для которого пользователь вручную запустил «Умный поиск». */
  const [smartQuery, setSmartQuery] = useState<string | null>(null);
  /** Прежний smart-запрос, для которого подавляется фоновый `mode=instant` до срабатывания дебаунса. */
  const [suppressedInstantQuery, setSuppressedInstantQuery] = useState<string | null>(null);

  const trimmedQuery = query.trim();
  const queryReady = searchQueryReady(query);
  const searchCycle = useSearchCycle(open, queryReady);
  // Немедленный сброс дебаунса при закрытии окна или очистке (< 2 символов) не даёт старым
  // фасетам/выдаче «всплыть» при быстром вводе нового слова быстрее 200 мс (#1264).
  const debounced = useDebouncedValue(open && queryReady ? trimmedQuery : '', INSTANT_DEBOUNCE_MS, {
    immediateWhenEmpty: true,
  });
  if (suppressedInstantQuery !== null && (!open || debounced === trimmedQuery)) {
    setSuppressedInstantQuery(null);
  }
  const effectiveQuery = open && immediateQuery === trimmedQuery ? trimmedQuery : debounced;
  const isSmartForCurrent =
    open && smartQuery !== null && smartQuery === trimmedQuery && trimmedQuery.length >= 2;
  const activeMode: SearchMode = isSmartForCurrent ? 'semantic' : 'instant';
  const instantSuppressed =
    activeMode === 'instant' &&
    suppressedInstantQuery !== null &&
    effectiveQuery === suppressedInstantQuery &&
    effectiveQuery !== trimmedQuery;
  const canSearch = open && queryReady && effectiveQuery.length >= 2 && !instantSuppressed;

  const { result, hits, hint, meta, facets } = useSearchCommandResults({
    open,
    queryReady,
    canSearch,
    effectiveQuery,
    activeMode,
    types,
    projectId: effectiveProjectId,
    period,
    sort,
    userId,
    searchCycle,
  });
  const { data, isFetching, isPlaceholderData, isError, error } = result;

  // Кешируем доступность умного поиска на время сессии: при очистке поля или сетевой ошибке
  // кнопка «Умный поиск» не мигает (#1264).
  useEffect(() => {
    if (canSearch && !isError && !isPlaceholderData && meta.semanticAvailable !== undefined) {
      setSemanticAvailable(meta.semanticAvailable);
    }
  }, [canSearch, isError, isPlaceholderData, meta.semanticAvailable, setSemanticAvailable]);

  const semanticAvailable =
    canSearch && !isError && meta.semanticAvailable !== undefined
      ? meta.semanticAvailable
      : cachedSemanticAvailable;
  const canRunSmart = semanticAvailable && trimmedQuery.length >= 2;
  const showScore = isSmartForCurrent && meta.mode === 'semantic';
  const timeout = error instanceof ApiError && error.code === 'SEARCH_TIMEOUT';
  const showTopHit =
    canSearch && sort === 'relevance' && hits.length > 0 && isConfidentTopHit(hits, meta.mode);
  const hasActiveFilters =
    types.length > 0 ||
    (hasProjects && projectId !== null) ||
    period !== 'any' ||
    sort !== 'relevance';

  // Спиннер и скелетон умного поиска включаются как при первом переходе из instant, так и при
  // смене фильтра внутри semantic (когда данные удерживаются через placeholderData), но только > 300 мс.
  const smartLoading =
    canSearch &&
    isSmartForCurrent &&
    isFetching &&
    (meta.mode !== 'semantic' || Boolean(isPlaceholderData));
  const showInputSpinner = useDelayedFlag(isFetching && !smartLoading, SMART_SKELETON_DELAY_MS);
  const showSmartSpinner = useDelayedFlag(smartLoading, SMART_SKELETON_DELAY_MS);
  const showDegraded = isSmartForCurrent && meta.degradedToInstant && !showSmartSpinner;
  const smartButtonActive = showScore || smartLoading;

  // Условный placeholderData удерживает прошлый ответ при активном вводе (`data !== undefined`),
  // поэтому «Ничего не найдено» не пропадает и не мерцает между нажатиями клавиш.
  const showEmptyState =
    canSearch &&
    !isError &&
    !showSmartSpinner &&
    hits.length === 0 &&
    (data !== undefined || !isFetching);
  // Подсказываем «Нажмите „Умный поиск“», пока активная выдача не semantic: при смене фильтра
  // внутри уже активного Умного поиска (`meta.mode === 'semantic'`) текст не прыгает на 300 мс (#1264).
  const suggestSmart =
    (!isSmartForCurrent || meta.mode !== 'semantic') && semanticAvailable && hint !== 'index_empty';

  const hasVisibleHits = !isError && !showSmartSpinner && hits.length > 0;
  const safeIndex = hasVisibleHits ? Math.min(activeIndex, hits.length - 1) : -1;
  const activeHit = hasVisibleHits && safeIndex >= 0 ? (hits[safeIndex] ?? null) : null;
  const activeOptionId = activeHit ? `search-opt-${activeHit.type}-${activeHit.id}` : undefined;

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, activeMode, types, effectiveProjectId, period, sort]);

  useEffect(() => {
    if (!open && (!isMobile || !trimmedQuery)) {
      setSmartQuery(null);
      setImmediateQuery(null);
      setSuppressedInstantQuery(null);
    }
  }, [open, isMobile, trimmedQuery]);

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
    setSuppressedInstantQuery(null);
    if (isSmartForCurrent && (meta.degradedToInstant || isError)) {
      // Не обрываем уже летящий тяжёлый GPU-запрос при двойном клике / Ctrl+Enter (#1264).
      if (isFetching) return;
      void result.refetch();
      return;
    }
    setSmartQuery(trimmedQuery);
    setImmediateQuery(trimmedQuery);
  }

  /** Любая правка текста возвращает обычный быстрый поиск. */
  function handleQueryChange(value: string) {
    if (smartQuery !== null) setSuppressedInstantQuery(smartQuery);
    setImmediateQuery(null);
    setSmartQuery(null);
    setQuery(value);
  }

  /** Клик по недавнему запросу запускает быстрый поиск сразу без ожидания дебаунса и возвращает фокус в поле. */
  function handlePickRecent(value: string) {
    setSuppressedInstantQuery(null);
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

  const isFreshResult = !isPlaceholderData && effectiveQuery === trimmedQuery;
  const mobileLinksQuery =
    isMobile &&
    canSearch &&
    !hasActiveFilters &&
    !isSmartForCurrent &&
    effectiveQuery === trimmedQuery
      ? effectiveQuery
      : undefined;

  function pick(hit: SearchHit) {
    if (!isFreshResult) return;
    recent.push(query);
    openHit(hit);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeSearch())}>
      <DialogContent
        mobileSheet={false}
        showCloseButton={false}
        aria-describedby={undefined}
        data-smart-active={showScore ? 'true' : undefined}
        data-mobile-route-layer={mobileLayer ? '' : undefined}
        onOpenAutoFocus={
          isMobile
            ? (event) => {
                event.preventDefault();
                inputRef.current?.focus();
              }
            : undefined
        }
        className={cn(
          // Точечный [transition-duration:300ms] не перебивает --tw-duration:100ms у animate-in/animate-out (#1264).
          // Ширина учитывает фиксированную в px типографику + rem-отступы под --ui-scale (1.0–1.25),
          // чтобы полоса чипов и «Сортировка» не обрезались и выравнивались по кнопке «Умный поиск» (#1269).
          'flex h-[min(78vh,700px)] min-h-[min(460px,calc(100dvh-2rem))] w-[min(calc(660px_+_18.5rem),94vw)] max-w-none flex-col gap-0 overflow-hidden rounded-[18px] p-0 text-popover-foreground ring-0 transition-[border-color,box-shadow] [transition-duration:300ms] sm:max-w-[min(calc(660px_+_18.5rem),94vw)]',
          showScore ? 'search-smart-frame' : 'frame-shadow border border-border bg-popover',
          isMobile &&
            'inset-0 top-0 left-0 h-dvh max-h-dvh min-h-0 w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0 shadow-none pt-[env(safe-area-inset-top,0px)] pb-[var(--keyboard-inset,0px)] sm:max-w-none',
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
            onKeyDown={(e) =>
              handleSearchInputKey(e, {
                smart: runSmartSearch,
                hasHits: hasVisibleHits,
                move: (step) => {
                  keyboardNavRef.current = true;
                  setActiveIndex((prev) => (prev + hits.length + step) % hits.length);
                },
                pick: () => {
                  if (activeHit && isFreshResult) pick(activeHit);
                },
              })
            }
            onRunSmartSearch={runSmartSearch}
            onClearQuery={handleClearQuery}
            onClose={closeSearch}
          />

          {!isMobile && <SearchFilterBar facets={facets} />}

          {showDegraded ? <SearchDegradedBanner /> : null}

          <SearchResultsList
            preserveLayer={!!mobileLayer}
            mobileLinksQuery={mobileLinksQuery}
            trimmedQuery={trimmedQuery}
            canSearch={canSearch}
            isError={isError}
            timeout={timeout}
            showSemanticSkeleton={showSmartSpinner}
            showEmptyState={showEmptyState}
            suggestSmart={suggestSmart}
            hasActiveFilters={hasActiveFilters}
            showTopHit={showTopHit}
            showScore={showScore}
            hits={hits}
            hint={hint}
            recentItems={recent.items}
            safeIndex={safeIndex}
            hasNextPage={Boolean(result.hasNextPage) && isFreshResult}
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

          {isMobile ? (
            <MobileSmartSearchChip
              available={canRunSmart}
              active={smartButtonActive}
              loading={showSmartSpinner}
              onRun={runSmartSearch}
            />
          ) : (
            <SearchFooter
              semanticAvailable={semanticAvailable}
              total={meta.total}
              totalCapped={meta.totalCapped}
              tookMs={meta.tookMs}
              hasQuery={canSearch && !isError}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
