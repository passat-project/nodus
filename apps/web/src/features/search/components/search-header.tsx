import { useEffect, type KeyboardEvent, type RefObject } from 'react';
import { Loader2, PanelLeft, PanelRight, Search, Sparkles, X } from 'lucide-react';
import type { SearchMode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { registerComposer, unregisterComposer } from '../../../shared/chat/composer-focus.js';

/**
 * Регистрирует поле ввода поиска в механизме «вечного курсора» (`search:portal`),
 * пока диалог `Ctrl+K` открыт: обычные клики по фильтрам/кнопкам возвращают каретку
 * обратно в поисковую строку без нарушения выделения текста и открытых поповеров.
 */
export function useSearchComposerFocus(
  open: boolean,
  inputRef: RefObject<HTMLInputElement | null>,
): void {
  useEffect(() => {
    if (!open) return;
    let attached: HTMLInputElement | null = null;
    let frame = 0;
    const attach = () => {
      const el =
        inputRef.current ?? document.querySelector<HTMLInputElement>('[data-slot="command-input"]');
      if (!el) {
        frame = requestAnimationFrame(attach);
        return;
      }
      attached = el;
      registerComposer('search:portal', el);
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      if (attached) unregisterComposer('search:portal', attached);
    };
  }, [open, inputRef]);
}

interface SearchHeaderProps {
  open: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  mode: SearchMode;
  semanticAvailable: boolean;
  isFetching: boolean;
  filtersOpen: boolean;
  filtersActiveCount: number;
  previewOpen: boolean;
  activeOptionId: string | undefined;
  onQueryChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onToggleMode: () => void;
  onToggleFilters: () => void;
  onTogglePreview: () => void;
  onClearOrClose: () => void;
}

/**
 * Верхняя воздушная поисковая строка окна `Ctrl+K` (#1253):
 * - широкое поле ввода с «вечным курсором» (`data-slot="command-input"`);
 * - кнопка-переключатель «По смыслу (`Ctrl+Enter`)» с мягким индиго-контуром в активном режиме;
 * - кнопки сворачивания левой панели фильтров и правой панели предпросмотра;
 * - крестик (очищает текст либо закрывает пустое окно).
 */
export function SearchHeader({
  open,
  inputRef,
  query,
  mode,
  semanticAvailable,
  isFetching,
  filtersOpen,
  filtersActiveCount,
  previewOpen,
  activeOptionId,
  onQueryChange,
  onKeyDown,
  onToggleMode,
  onToggleFilters,
  onTogglePreview,
  onClearOrClose,
}: SearchHeaderProps) {
  useSearchComposerFocus(open, inputRef);
  const semanticOn = mode === 'semantic';
  const hasQuery = query.trim() !== '';

  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-2 border-b px-3 py-2.5 transition-colors',
        semanticOn ? 'border-primary/35 bg-primary/[0.04]' : 'border-border/70 bg-popover',
      )}
    >
      {/* Кнопка сворачивания левой панели фильтров */}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onToggleFilters}
        aria-label={ui.search.filters.toggleFilters}
        aria-pressed={filtersOpen}
        title={ui.search.filters.toggleFilters}
        className={cn(
          'relative shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground',
          filtersOpen && 'bg-accent/70 text-foreground',
        )}
      >
        <PanelLeft className="size-4" />
        {!filtersOpen && filtersActiveCount > 0 ? (
          <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />
        ) : null}
      </Button>

      {/* Широкое поле запроса в духе Google / Raycast */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-1">
        {isFetching ? (
          <Loader2 className="size-4 shrink-0 animate-spin text-primary" aria-hidden />
        ) : semanticOn ? (
          <Sparkles className="size-4 shrink-0 text-primary" aria-hidden />
        ) : (
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <input
          ref={inputRef}
          data-slot="command-input"
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="search-results-listbox"
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={semanticOn ? ui.search.semanticPlaceholder : ui.search.placeholder}
          className="h-9 w-full min-w-0 bg-transparent text-[15px] leading-6 text-foreground placeholder:text-muted-foreground/75 focus:outline-none"
        />
      </div>

      {/* Кнопка-переключатель «По смыслу (Ctrl+Enter)» */}
      <button
        type="button"
        data-testid="search-semantic-toggle"
        disabled={!semanticAvailable}
        aria-pressed={semanticOn}
        title={
          !semanticAvailable
            ? ui.search.mode.semanticUnavailable
            : semanticOn
              ? ui.search.mode.semanticActiveTooltip
              : ui.search.mode.semanticTooltip
        }
        onClick={onToggleMode}
        className={cn(
          'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition-colors',
          semanticOn
            ? 'border-primary/50 bg-primary/12 text-primary'
            : 'border-border bg-card text-muted-foreground hover:border-input hover:text-foreground',
          !semanticAvailable &&
            'cursor-not-allowed opacity-50 hover:border-border hover:text-muted-foreground',
        )}
      >
        <Sparkles className="size-3.5 shrink-0" aria-hidden />
        <span>{ui.search.mode.semantic}</span>
        <kbd
          className={cn(
            'hidden rounded border px-1 py-0.5 font-mono text-[10px] leading-none sm:inline-block',
            semanticOn
              ? 'border-primary/35 bg-primary/10 text-primary'
              : 'border-border/80 bg-muted/70 text-muted-foreground',
          )}
        >
          {ui.search.mode.semanticHotkey}
        </kbd>
      </button>

      {/* Кнопка сворачивания правой панели предпросмотра (видна от lg / 1024px) */}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onTogglePreview}
        aria-label={ui.search.filters.togglePreview}
        aria-pressed={previewOpen}
        title={ui.search.filters.togglePreview}
        className={cn(
          'hidden shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground lg:inline-flex',
          previewOpen && 'bg-accent/70 text-foreground',
        )}
      >
        <PanelRight className="size-4" />
      </Button>

      {/* Очистить непустой запрос / закрыть пустое окно */}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onClearOrClose}
        aria-label={hasQuery ? ui.search.clear : ui.search.close}
        title={hasQuery ? ui.search.clear : ui.search.close}
        className="shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}
