import { Loader2 } from 'lucide-react';
import type { SearchFileHit, SearchHint, SearchHit } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { SearchHitOption } from './search-hit-row.js';
import { MobileSearchLinks } from './mobile-search-links.js';
import {
  SearchEmptyState,
  SearchErrorState,
  SearchSemanticSkeleton,
  SearchStartState,
} from './search-states.js';

interface SearchResultsListProps {
  preserveLayer?: boolean;
  mobileLinksQuery?: string;
  trimmedQuery: string;
  canSearch: boolean;
  isError: boolean;
  /** Ошибка догрузки следующей страницы «Показать ещё» при сохранении уже найденных строк (#2039). */
  isFetchNextPageError?: boolean;
  timeout: boolean;
  showSemanticSkeleton: boolean;
  showEmptyState: boolean;
  suggestSmart: boolean;
  hasActiveFilters: boolean;
  showTopHit: boolean;
  showScore: boolean;
  hits: readonly SearchHit[];
  hint: SearchHint | null;
  recentItems: readonly string[];
  safeIndex: number;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  setOptionRef: (key: string, el: HTMLDivElement | null) => void;
  onPickRecent: (text: string) => void;
  onResetFilters: () => void;
  onRetry: () => void;
  onHoverIndex: (index: number) => void;
  onSelectHit: (hit: SearchHit) => void;
  onOpenFileSource?: (hit: SearchFileHit) => void;
  onFetchNextPage: () => void;
}

/**
 * Центральная прокручиваемая лента результатов окна `Ctrl+K` на всю ширину (#1253, #1259):
 * стартовый экран, немерцающее пустое состояние с кнопкой сброса фильтров, отложенный
 * скелетон (> 300 мс), карточка «Лучшее совпадение» (Top Hit), плотные строки и догрузка.
 */
export function SearchResultsList({
  preserveLayer,
  mobileLinksQuery,
  trimmedQuery,
  canSearch,
  isError,
  isFetchNextPageError = false,
  timeout,
  showSemanticSkeleton,
  showEmptyState,
  suggestSmart,
  hasActiveFilters,
  showTopHit,
  showScore,
  hits,
  hint,
  recentItems,
  safeIndex,
  hasNextPage,
  isFetchingNextPage,
  setOptionRef,
  onPickRecent,
  onResetFilters,
  onRetry,
  onHoverIndex,
  onSelectHit,
  onOpenFileSource,
  onFetchNextPage,
}: SearchResultsListProps) {
  const renderOption = (hit: SearchHit, index: number, featured: boolean) => {
    const key = `${hit.type}:${hit.id}`;
    return (
      <SearchHitOption
        key={key}
        hit={hit}
        selected={index === safeIndex}
        showScore={showScore}
        featured={featured}
        optionRef={(el) => setOptionRef(key, el)}
        onHover={() => onHoverIndex(index)}
        onSelect={() => onSelectHit(hit)}
        onOpenFileSource={onOpenFileSource}
      />
    );
  };

  const empty = showEmptyState ? (
    <SearchEmptyState
      hint={hint}
      suggestSmart={suggestSmart}
      hasActiveFilters={hasActiveFilters}
      onResetFilters={onResetFilters}
    />
  ) : null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-3 py-2">
      {trimmedQuery === '' ? (
        <SearchStartState recentItems={recentItems} onPickRecent={onPickRecent} />
      ) : null}

      {trimmedQuery.length === 1 ? (
        <div className="flex flex-1 items-center justify-center px-4 py-10 text-center text-[14px] text-muted-foreground">
          {ui.search.emptyHint}
        </div>
      ) : null}

      {showSemanticSkeleton ? <SearchSemanticSkeleton /> : null}

      {/* Ошибка и скелетон взаимоисключаемы при повторе Умного поиска (#1264). */}
      {canSearch && isError && !showSemanticSkeleton ? (
        <SearchErrorState timeout={timeout} onRetry={onRetry} />
      ) : null}

      {mobileLinksQuery && mobileLinksQuery.length <= 128 ? (
        <MobileSearchLinks query={mobileLinksQuery} empty={empty} preserveLayer={preserveLayer} />
      ) : (
        empty
      )}

      {!isError && !showSemanticSkeleton && hits.length > 0 ? (
        <div className="flex flex-col gap-1">
          {/* role="listbox" вешаем строго на список опций выдачи (без пустых экранов и кнопки догрузки, #1264). */}
          <div
            id="search-results-listbox"
            role="listbox"
            aria-label={ui.search.resultsHeading}
            className="flex flex-col gap-1"
          >
            {showTopHit ? (
              <div role="presentation" className="mb-2 flex flex-col gap-1.5 pt-0.5">
                <span
                  aria-hidden="true"
                  className="px-2.5 text-[11px] font-semibold tracking-[0.08em] text-primary uppercase"
                >
                  {ui.search.topHit}
                </span>
                {renderOption(hits[0]!, 0, true)}
              </div>
            ) : null}

            {showTopHit && hits.length > 1 ? (
              <span
                aria-hidden="true"
                className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase"
              >
                {ui.search.resultsHeading}
              </span>
            ) : null}

            {hits
              .slice(showTopHit ? 1 : 0)
              .map((hit, idx) => renderOption(hit, showTopHit ? idx + 1 : idx, false))}
          </div>

          {isFetchNextPageError ? (
            <div
              role="alert"
              data-testid="search-next-page-error"
              className="mt-2 mb-1 flex items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning-soft/70 px-3 py-2 text-[13px] text-foreground"
            >
              <span>{timeout ? ui.search.timeoutTitle : ui.search.errorTitle}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 gap-1.5 text-[13px]"
                disabled={isFetchingNextPage}
                onClick={onFetchNextPage}
              >
                {isFetchingNextPage ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
                ) : null}
                <span>{ui.search.retry}</span>
              </Button>
            </div>
          ) : hasNextPage ? (
            <div className="pt-2 pb-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
                disabled={isFetchingNextPage}
                onClick={onFetchNextPage}
              >
                {isFetchingNextPage ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
                ) : null}
                <span>{ui.search.showMore}</span>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
