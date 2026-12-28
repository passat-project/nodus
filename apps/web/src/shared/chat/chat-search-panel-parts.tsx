import { Fragment, type RefObject } from 'react';
import { ArrowLeft, Funnel, Keyboard, Search, X } from 'lucide-react';
import { SEARCH_LIMITS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { FavoriteHitRow } from './favorite-hit-row.js';
import { formatDayLabel } from './message-groups.js';
import type { ChatPanelSearchHit } from './chat-search-panel-helpers.js';
import type { NotesFilter } from './notes-flow.js';

/** Шапка панели поиска чата (кнопка назад/крестик + поле ввода + очистка/воронка фильтров). */
export function ChatSearchHeader({
  headerClass,
  overFiles,
  isFavorites,
  projectId,
  q,
  filtersActive,
  filtersOpen,
  inputRef,
  onQueryChange,
  onToggleFilters,
  onBack,
  onClose,
}: {
  headerClass: string;
  overFiles: boolean;
  isFavorites: boolean;
  projectId?: string | null;
  q: string;
  filtersActive: boolean;
  filtersOpen: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (next: string) => void;
  onToggleFilters: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className={cn('flex shrink-0 items-center gap-2 border-b border-border px-3', headerClass)}
    >
      <Button
        variant="ghost"
        size="icon"
        className="shrink-0 hover:bg-accent"
        onClick={overFiles ? onBack : onClose}
        aria-label={overFiles ? ui.chat.membersBack : ui.common.close}
        title={overFiles ? ui.chat.membersBack : ui.common.close}
      >
        {overFiles ? <ArrowLeft /> : <X />}
      </Button>
      <span className="relative min-w-0 flex-1">
        <Search
          className="pointer-events-none absolute left-2 top-1/2 size-[0.8rem] -translate-y-1/2 text-muted-foreground"
          strokeWidth={1.75}
        />
        <input
          ref={inputRef}
          maxLength={SEARCH_LIMITS.queryMax}
          value={q}
          placeholder={
            isFavorites
              ? ui.chat.searchPlaceholder
              : projectId
                ? ui.chat.projectSpace.searchProjectMessagesPlaceholder
                : ui.chat.searchMessagesPlaceholder
          }
          aria-label={isFavorites ? ui.chat.searchMessages : ui.chat.searchMessagesPlaceholder}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            if (q !== '') {
              onQueryChange('');
              return;
            }
            if (overFiles) onBack();
            else onClose();
          }}
          className={cn(
            'h-8 w-full rounded-lg bg-muted/60 pl-7 text-sm outline-none transition-colors focus-visible:bg-muted',
            isFavorites ? 'pr-[4.25rem]' : 'pr-8',
          )}
        />
        <span className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center">
          {q !== '' ? (
            <button
              type="button"
              aria-label={ui.chat.searchClear}
              title={ui.chat.searchClear}
              onClick={() => onQueryChange('')}
              className="flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" strokeWidth={2} />
            </button>
          ) : null}
          {isFavorites ? (
            <button
              type="button"
              aria-label={ui.chat.searchFilters}
              aria-pressed={filtersActive}
              aria-expanded={filtersOpen}
              title={ui.chat.searchFilters}
              onClick={onToggleFilters}
              className={cn(
                'ml-0.5 flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground',
                filtersActive ? 'text-info' : 'text-muted-foreground',
              )}
            >
              <Funnel className="size-[0.8rem]" strokeWidth={1.75} />
            </button>
          ) : null}
        </span>
      </span>
    </div>
  );
}

/** Выдвижная панель фильтров «Избранного» (Записи/Избранное + эмодзи-метки), вынесена из `chat-search-panel.tsx` ради I5. */
export function ChatSearchFiltersDrawer({
  open,
  filter,
  onFilterChange,
  labels,
  allLabels,
  onToggleLabel,
}: {
  open: boolean;
  filter: NotesFilter;
  onFilterChange: (next: NotesFilter) => void;
  labels: readonly string[];
  allLabels: readonly string[];
  onToggleLabel: (emoji: string) => void;
}) {
  return (
    <div
      className={cn(
        'grid shrink-0 transition-[grid-template-rows] duration-200 ease-out',
        open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
      )}
    >
      <div className="overflow-hidden">
        <div className="flex flex-col gap-2.5 border-b border-border px-3 py-2.5">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['notes', ui.chat.notesFilterNotes],
                ['favorites', ui.chat.notesFilterFavorites],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => onFilterChange(filter === value ? 'all' : value)}
                aria-pressed={filter === value}
                className={cn(
                  'rounded-full px-2.5 py-1 text-body-xs transition-colors',
                  filter === value
                    ? 'bg-accent text-foreground'
                    : 'bg-muted/60 text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {allLabels.length === 0 ? (
            <span className="text-xs text-muted-foreground/80">{ui.chat.searchLabelsEmpty}</span>
          ) : (
            <div className="flex flex-wrap gap-1">
              {allLabels.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => onToggleLabel(emoji)}
                  aria-pressed={labels.includes(emoji)}
                  aria-label={emoji}
                  className={cn(
                    'inline-flex h-[1.4rem] min-w-[1.4rem] items-center justify-center rounded-full px-2 text-sm leading-none transition-colors',
                    labels.includes(emoji)
                      ? 'bg-info-soft/60 text-info ring-1 ring-info/40'
                      : 'bg-muted text-muted-foreground hover:text-foreground',
                  )}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Список результатов и состояний (загрузка/ошибка/подсказка/автосмена раскладки/догрузка) панели поиска чата. */
export function ChatSearchResultsBody({
  isFavorites,
  q,
  needle,
  filtersActive,
  localCardsEmpty,
  searchError,
  errorInfo,
  isFetchingResults,
  emptyHintText,
  correctedQuery,
  shown,
  canLoadMore,
  isFetchingNextPage,
  onLoadMore,
  onJump,
}: {
  isFavorites: boolean;
  q: string;
  needle: string;
  filtersActive: boolean;
  localCardsEmpty: boolean;
  searchError: boolean;
  errorInfo: { title: string; hint?: string };
  isFetchingResults: boolean;
  emptyHintText: string;
  correctedQuery: string | null;
  shown: readonly ChatPanelSearchHit[];
  canLoadMore: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  onJump: (entry: ChatPanelSearchHit) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
      {isFavorites && q.trim() === '' && !filtersActive && localCardsEmpty ? (
        <span className="flex flex-1 flex-col items-center justify-center gap-2 px-3 text-center">
          <Search className="size-8 text-muted-foreground/40" strokeWidth={1.5} />
          <span className="text-xs text-muted-foreground/80">{ui.chat.favoritesEmpty}</span>
        </span>
      ) : needle === '' && (!isFavorites || !filtersActive) ? (
        <span className="flex flex-1 flex-col items-center justify-center gap-2 px-3 text-center">
          <Search className="size-8 text-muted-foreground/40" strokeWidth={1.5} />
          <span className="text-xs text-muted-foreground/80">{ui.chat.searchHint}</span>
        </span>
      ) : !isFavorites && needle.length < SEARCH_LIMITS.queryMin ? (
        <span className="px-2 py-2 text-xs text-muted-foreground/80">{ui.chat.searchMinChars}</span>
      ) : searchError && shown.length === 0 ? (
        <div className="flex flex-col gap-1 px-2 py-2 text-xs text-muted-foreground/80">
          <span className="font-medium text-foreground/80">{errorInfo.title}</span>
          {errorInfo.hint ? <span>{errorInfo.hint}</span> : null}
        </div>
      ) : isFetchingResults && shown.length === 0 ? (
        <span className="px-2 py-2 text-xs text-muted-foreground/80">{ui.chat.searchLoading}</span>
      ) : shown.length === 0 ? (
        <span className="px-2 py-2 text-xs text-muted-foreground/80">{emptyHintText}</span>
      ) : (
        <>
          {correctedQuery ? (
            <div
              role="status"
              data-testid="chat-search-layout-banner"
              className="mb-1 flex items-center gap-1.5 rounded-md bg-muted/45 px-2 py-1 text-[11.5px] text-muted-foreground"
            >
              <Keyboard className="size-[0.8rem] shrink-0 text-muted-foreground/80" aria-hidden />
              <span className="min-w-0 truncate">
                {ui.search.layoutSwitchedPrefix}{' '}
                <span className="font-medium text-foreground">«{correctedQuery}»</span>
              </span>
            </div>
          ) : null}
          {shown.map((entry, index) => {
            const prev = shown[index - 1];
            const day = formatDayLabel(entry.date);
            const newDay = prev === undefined || formatDayLabel(prev.date) !== day;
            return (
              <Fragment key={entry.id}>
                {newDay ? (
                  <span className="pb-1 pt-2 text-center text-xs text-muted-foreground">{day}</span>
                ) : null}
                <FavoriteHitRow
                  author={entry.author}
                  snippet={entry.snippet}
                  attachments={entry.attachments}
                  favorited={entry.favorited ?? entry.kind === 'favorite'}
                  highlightSnippet={Boolean(entry.highlight)}
                  onJump={() => onJump(entry)}
                />
              </Fragment>
            );
          })}
          {canLoadMore ? (
            <button
              type="button"
              onClick={onLoadMore}
              disabled={isFetchingNextPage}
              className="mt-1 w-full rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:opacity-60"
            >
              {isFetchingNextPage ? ui.chat.searchLoading : ui.search.showMore}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
