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
  onClearQuery: () => void;
}

/**
 * Верхняя поисковая строка окна `Ctrl+K` (#1253, #1259):
 * - широкое поле ввода с «вечным курсором» (`data-slot="command-input"`) и единственным
 *   крестиком очистки текста справа внутри поля (появляется только при непустом запросе);
 * - акцентная primary-кнопка действия «Умный поиск» у правого края шапки (без дубля
 *   `Ctrl+Enter` и без второго крестика — закрытие окна по `Esc` или клику мимо).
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
  onClearQuery,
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
      {/* Поле запроса + единственный крестик очистки (только при непустом тексте) */}
      <div className="flex min-w-0 flex-1 items-center gap-2 px-1 py-0.5">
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
        {hasQuery ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClearQuery}
            aria-label={ui.search.clear}
            title={ui.search.clear}
            className="size-7 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" />
          </Button>
        ) : null}
      </div>

      {/* Главное действие окна — акцентная primary-кнопка «Умный поиск» у правого края */}
      <Button
        type="button"
        size="sm"
        data-testid="search-smart-button"
        disabled={!canRunSmart}
        title={smartTooltip}
        onClick={onRunSmartSearch}
        className={cn(
          'h-8 shrink-0 gap-1.5 rounded-lg px-3.5 text-[13px] font-medium whitespace-nowrap',
          smartActive && 'ring-2 ring-primary/30',
        )}
      >
        {smartLoading ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="size-3.5 shrink-0" aria-hidden />
        )}
        <span>{ui.search.mode.semantic}</span>
      </Button>
    </div>
  );
}
