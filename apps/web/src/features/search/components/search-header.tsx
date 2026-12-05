import { useEffect, type KeyboardEvent, type RefObject } from 'react';
import { Loader2, Search, Sparkles, X } from 'lucide-react';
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
  semanticAvailable: boolean;
  canRunSmart: boolean;
  smartActive: boolean;
  smartLoading: boolean;
  isFetching: boolean;
  activeOptionId: string | undefined;
  onQueryChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onRunSmartSearch: () => void;
  onClearOrClose: () => void;
}

/**
 * Верхняя поисковая строка окна `Ctrl+K` (#1253, #1259):
 * - широкое поле ввода с «вечным курсором» (`data-slot="command-input"`) на спокойном фоне;
 * - кнопка действия «Умный поиск» без дублирования горячей клавиши (она указана в подвале):
 *   неактивна до ввода запроса, запускает семантический поиск по текущему введённому тексту;
 * - крестик (очищает текст либо закрывает пустое окно).
 */
export function SearchHeader({
  open,
  inputRef,
  query,
  semanticAvailable,
  canRunSmart,
  smartActive,
  smartLoading,
  isFetching,
  activeOptionId,
  onQueryChange,
  onKeyDown,
  onRunSmartSearch,
  onClearOrClose,
}: SearchHeaderProps) {
  useSearchComposerFocus(open, inputRef);
  const hasQuery = query.trim() !== '';

  const smartTooltip = !semanticAvailable
    ? ui.search.mode.semanticUnavailable
    : !canRunSmart
      ? ui.search.mode.semanticNeedQuery
      : smartActive
        ? ui.search.mode.semanticActiveTooltip
        : ui.search.mode.semanticTooltip;

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/70 bg-popover px-3.5 py-2.5">
      {/* Широкое поле запроса на спокойном фоне без окраски шапки */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1 py-1">
        {isFetching && !smartLoading ? (
          <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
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
          placeholder={ui.search.placeholder}
          className="h-9 w-full min-w-0 bg-transparent text-[15px] leading-6 text-foreground placeholder:text-muted-foreground/75 focus:outline-none"
        />
      </div>

      {/* Кнопка действия «Умный поиск» (без kbd-дубля — хоткей указан один раз в подвале) */}
      <button
        type="button"
        data-testid="search-smart-button"
        disabled={!canRunSmart}
        title={smartTooltip}
        onClick={onRunSmartSearch}
        className={cn(
          'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium whitespace-nowrap transition-colors',
          !canRunSmart
            ? 'cursor-not-allowed border-border/70 bg-muted/40 text-muted-foreground/60'
            : smartActive
              ? 'border-primary/45 bg-primary/12 text-primary'
              : 'border-input bg-card text-foreground hover:border-primary/40 hover:bg-primary/8 hover:text-primary',
        )}
      >
        {smartLoading ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="size-3.5 shrink-0" aria-hidden />
        )}
        <span>{ui.search.mode.semantic}</span>
      </button>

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
