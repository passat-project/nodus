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
  /** Отложенный флаг (> 300 мс), чтобы лупа не дёргалась на спиннер при быстром вводе. */
  showInputSpinner: boolean;
  activeOptionId: string | undefined;
  onQueryChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onRunSmartSearch: () => void;
  onClearOrClose: () => void;
}

/**
 * Верхняя поисковая строка окна `Ctrl+K` (#1253, #1259):
 * - широкое поле ввода с «вечным курсором» (`data-slot="command-input"`) и статичной лупой
 *   (спиннер появляется только если ответ реально задерживается дольше 300 мс);
 * - акцентная primary-кнопка действия «Умный поиск» (без дубля `Ctrl+Enter`; неактивна до ввода ≥ 2 символов);
 * - один крестик у правого верхнего угла: очищает непустой запрос либо закрывает пустое окно.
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
      {/* Поле запроса со стабильной лупой (спиннер только при задержке > 300 мс) */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1 py-0.5">
        {showInputSpinner ? (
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

      {/* Кнопка действия «Умный поиск» (primary, без kbd-дубля) */}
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

      {/* Единственный крестик справа: очищает текст либо закрывает пустое окно */}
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
