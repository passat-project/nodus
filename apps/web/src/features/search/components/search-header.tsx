import { useEffect, type KeyboardEvent, type RefObject } from 'react';
import { ArrowLeft, Loader2, Search, Sparkles, X } from 'lucide-react';
import { SEARCH_LIMITS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { registerComposer, unregisterComposer } from '../../../shared/chat/composer-focus.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileSearchRefine } from './mobile-search-refine.js';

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
  smartActive: boolean;
  smartLoading: boolean;
  /** Отложенный флаг (> 300 мс), чтобы лупа не дёргалась на спиннер при быстром вводе. */
  showInputSpinner: boolean;
  /** Признак отрендеренного списка выдачи (`role="listbox"`) для `aria-expanded` и `aria-controls`. */
  expanded: boolean;
  activeOptionId: string | undefined;
  onQueryChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onRunSmartSearch: () => void;
  onClearQuery: () => void;
  onClose?: () => void;
}

/**
 * Воздушная шапка окна `Ctrl+K` в токенах `nodus-ui-style` (#1259, #1829):
 * - крупный шрифт запроса (`17px`), статичная лупа (спиннер только > 300 мс);
 * - компактный круглый крестик очистки текста (виден только при непустом вводе);
 * - фирменная всегда фиолетовая (`primary`) кнопка «✨ Умный поиск» с иконкой СЛЕВА,
 *   живым тактильным откликом на нажатие и без `cursor-not-allowed`;
 * - на десктопе справа после «Умный поиск» — крестик закрытия окна на той же оси `h-8`
 *   (на телефоне его роль выполняет стрелка «назад» слева).
 */
export function SearchHeader({
  open,
  inputRef,
  query,
  semanticAvailable,
  smartActive,
  smartLoading,
  showInputSpinner,
  expanded,
  activeOptionId,
  onQueryChange,
  onKeyDown,
  onRunSmartSearch,
  onClearQuery,
  onClose,
}: SearchHeaderProps) {
  const isMobile = useIsMobile();
  useSearchComposerFocus(open, inputRef);
  const hasQuery = query.trim() !== '';

  const smartTooltip = !semanticAvailable
    ? ui.search.mode.semanticUnavailable
    : smartActive
      ? ui.search.mode.semanticActiveTooltip
      : ui.search.mode.semanticTooltip;

  function handleSmartClick() {
    if (!semanticAvailable) return;
    if (query.trim().length < 2) {
      inputRef.current?.focus();
      return;
    }
    onRunSmartSearch();
  }

  return (
    <div
      className={cn(
        'flex shrink-0 items-center',
        isMobile ? 'gap-2 px-2.5 pt-2.5 pb-2' : 'gap-3 px-5 pt-4 pb-2.5',
      )}
    >
      {isMobile && onClose ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label={ui.common.close}
          className="size-11 shrink-0 text-muted-foreground"
        >
          <ArrowLeft className="size-5" />
        </Button>
      ) : null}
      {/* Крупное поле ввода со стабильной лупой */}
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center',
          isMobile ? 'h-11 gap-2 rounded-xl bg-muted/65 px-3' : 'gap-3',
        )}
      >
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
          maxLength={SEARCH_LIMITS.queryMax}
          role="combobox"
          aria-label={ui.search.title}
          aria-expanded={expanded}
          aria-controls={expanded ? 'search-results-listbox' : undefined}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          autoFocus={!isMobile}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={isMobile ? ui.mobile.search.placeholder : ui.search.placeholder}
          className="h-9 w-full min-w-0 bg-transparent text-[17px] leading-6 font-normal text-foreground placeholder:text-muted-foreground/65 focus:outline-none"
        />
      </div>

      {/* Круглый крестик очистки текста: на телефоне расширенная тач-зона 40×40 (виден только при непустом запросе) */}
      {hasQuery ? (
        <button
          type="button"
          onClick={onClearQuery}
          aria-label={ui.search.clear}
          title={ui.search.clear}
          className={cn(
            'flex shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors active:scale-95',
            isMobile
              ? 'size-10 hover:text-foreground'
              : 'size-6 bg-muted/85 hover:bg-accent hover:text-foreground',
          )}
        >
          <span
            className={cn(
              'flex items-center justify-center rounded-full',
              isMobile && 'size-6 bg-muted/85',
            )}
          >
            <X className="size-3.5" strokeWidth={2} />
          </span>
        </button>
      ) : null}

      {/* Обёртка со встроенным title сохраняет подсказку, даже когда кнопка disabled с pointer-events-none (#1264). */}
      {isMobile ? (
        <MobileSearchRefine />
      ) : (
        <span title={smartTooltip} className="inline-flex shrink-0">
          <Button
            type="button"
            size="sm"
            data-testid="search-smart-button"
            disabled={!semanticAvailable}
            onClick={handleSmartClick}
            aria-label={ui.search.mode.semantic}
            className={cn(
              'shrink-0 cursor-pointer gap-1.5 rounded-[10px] text-[13px] font-medium whitespace-nowrap transition-[background-color,transform,filter] active:scale-[0.97] active:brightness-95 disabled:cursor-default',
              isMobile ? 'h-9 px-2.5' : 'h-8 px-3.5',
            )}
          >
            {smartLoading ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
            ) : (
              <Sparkles className="size-3.5 shrink-0" aria-hidden />
            )}
            <span>{ui.search.mode.semantic}</span>
          </Button>
        </span>
      )}

      {!isMobile && onClose ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label={ui.search.close}
          title={ui.search.close}
          className="shrink-0 text-muted-foreground"
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
