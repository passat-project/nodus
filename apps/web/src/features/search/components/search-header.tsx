import { useEffect, type KeyboardEvent, type RefObject } from 'react';
import { Loader2, Search, Sparkles, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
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
  /** Отложенный флаг (> 300 мс), чтобы лупа не дёргалась на спиннер при быстром вводе. */
  showInputSpinner: boolean;
  activeOptionId: string | undefined;
  onQueryChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onRunSmartSearch: () => void;
  onClearQuery: () => void;
}

/**
 * Воздушная шапка окна `Ctrl+K` в духе ClickUp и токенах `nodus-ui-style` (#1259):
 * - крупный шрифт запроса (`17px`), щедрый воздух сверху и по бокам, статичная лупа;
 * - компактный круглый крестик очистки текста (появляется только при непустом вводе);
 * - фактурная кнопка «Умный поиск ✨» у правого края (без дубля `Ctrl+Enter`; закрытие
 *   окна — по `Esc` или клику мимо).
 */
export function SearchHeader({
  open,
  inputRef,
  query,
  semanticAvailable,
  canRunSmart,
  smartActive,
  smartLoading,
  showInputSpinner,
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
    <div className="flex shrink-0 items-center gap-3 px-5 pt-4 pb-2.5">
      {/* Крупное поле ввода со стабильной лупой */}
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {showInputSpinner ? (
          <Loader2
            className="size-[18px] shrink-0 animate-spin text-muted-foreground"
            aria-hidden
          />
        ) : (
          <Search className="size-[18px] shrink-0 text-muted-foreground/80" aria-hidden />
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
          className="h-9 w-full min-w-0 bg-transparent text-[17px] leading-6 font-normal text-foreground placeholder:text-muted-foreground/65 focus:outline-none"
        />
      </div>

      {/* Маленький круглый крестик очистки текста (виден только при непустом запросе) */}
      {hasQuery ? (
        <button
          type="button"
          onClick={onClearQuery}
          aria-label={ui.search.clear}
          title={ui.search.clear}
          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted/85 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X className="size-3.5" strokeWidth={2} />
        </button>
      ) : null}

      {/* Фактурная кнопка действия «Умный поиск ✨» в правом краю (без kbd-дубля) */}
      <button
        type="button"
        data-testid="search-smart-button"
        disabled={!canRunSmart}
        title={smartTooltip}
        onClick={onRunSmartSearch}
        className={cn(
          'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] border px-3 text-[13px] font-medium whitespace-nowrap transition-colors',
          !canRunSmart
            ? 'cursor-not-allowed border-border/70 bg-muted/35 text-muted-foreground/55'
            : smartActive
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-primary/40 bg-primary/10 text-primary hover:border-primary/65 hover:bg-primary/16',
        )}
      >
        <span>{ui.search.mode.semantic}</span>
        {smartLoading ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="size-3.5 shrink-0" aria-hidden />
        )}
      </button>
    </div>
  );
}
