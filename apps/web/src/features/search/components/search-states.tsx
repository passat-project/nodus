import { AlertTriangle, Clock, Keyboard, Search, SearchX, Sparkles } from 'lucide-react';
import type { SearchHint } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { MobileSmartSearchChip } from './mobile-search-controls.js';

/** Скелетон выдачи при длительном (> 300 мс) ручном запуске умного поиска без скачка высоты. */
export function SearchSemanticSkeleton() {
  return (
    <div
      data-testid="search-semantic-skeleton"
      className="flex flex-col gap-3 px-3 py-3"
      aria-busy="true"
    >
      <div className="flex items-center gap-2 text-[12px] text-primary">
        <Sparkles className="size-3.5 animate-pulse" aria-hidden />
        <span>{ui.search.mode.semanticLoading}</span>
      </div>
      <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card/70 p-3.5">
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3 w-1/3" />
      </div>
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="flex items-center gap-3 px-2 py-1.5">
          <Skeleton className="size-4 rounded" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-3/5" />
            <Skeleton className="h-3 w-4/5" />
          </div>
          <Skeleton className="h-5 w-10 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/** Ненавязчивая плашка при мягком откате умного поиска в точный. */
export function SearchDegradedBanner() {
  return (
    <div
      role="status"
      data-testid="search-degraded-banner"
      className="flex shrink-0 items-center gap-2 border-b border-warning/25 bg-warning-soft px-5 py-1.5 text-[12px] text-warning"
    >
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
      <span>{ui.search.mode.degradedBanner}</span>
    </div>
  );
}

/** Компактная пометка при автоматическом переключении раскладки клавиатуры (#1807). */
export function SearchLayoutBanner({ correctedQuery }: { correctedQuery: string }) {
  return (
    <div
      role="status"
      data-testid="search-layout-banner"
      className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-muted/35 px-5 py-1.5 text-[12px] text-muted-foreground"
    >
      <Keyboard className="size-[0.8rem] shrink-0 text-muted-foreground/80" aria-hidden />
      <span className="min-w-0 truncate">
        {ui.search.layoutSwitchedPrefix}{' '}
        <span className="font-medium text-foreground">«{correctedQuery}»</span>
      </span>
    </div>
  );
}

/** Базовые классы окна корпоративного поиска Ctrl+K (#1259, #1833: ширина рассчитана на 8 типов со счётчиками + фильтры/сортировку в одну строку без горизонтального скролла). */
export const SEARCH_DIALOG_BASE_CLASS =
  'flex h-[min(78vh,700px)] min-h-[min(460px,calc(100dvh-2rem))] w-[min(calc(780px_+_19rem),95vw)] max-w-none flex-col gap-0 overflow-hidden rounded-[18px] p-0 text-popover-foreground ring-0 transition-[border-color,box-shadow] [transition-duration:300ms] sm:max-w-[min(calc(780px_+_19rem),95vw)]';

export const SEARCH_DIALOG_MOBILE_CLASS =
  'inset-0 top-0 left-0 h-dvh max-h-dvh min-h-0 w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0 shadow-none pt-[env(safe-area-inset-top,0px)] pb-[var(--keyboard-inset,0px)] sm:max-w-none';

/** Контейнер статусных баннеров выдачи (деградация умного поиска и автосмена раскладки). */
export function SearchStatusBanners({
  showDegraded,
  correctedQuery,
}: {
  showDegraded: boolean;
  correctedQuery: string | null;
}) {
  return (
    <>
      {showDegraded ? <SearchDegradedBanner /> : null}
      {correctedQuery ? <SearchLayoutBanner correctedQuery={correctedQuery} /> : null}
    </>
  );
}

/** Начальный экран при пустом поле: недавние запросы или центрированная спокойная подсказка. */
export function SearchStartState({
  recentItems,
  onPickRecent,
}: {
  recentItems: readonly string[];
  onPickRecent: (text: string) => void;
}) {
  if (recentItems.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
        <span className="flex size-11 items-center justify-center rounded-2xl border border-border/70 bg-muted/45 text-muted-foreground">
          <Search className="size-5" strokeWidth={1.6} aria-hidden />
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-[14px] font-medium text-foreground">{ui.search.startHint}</p>
          <p className="text-[12.5px] text-muted-foreground">{ui.search.startSubhint}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-0.5 p-2">
      <div className="px-2.5 py-1.5 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        {ui.search.recent}
      </div>
      {recentItems.map((item) => (
        <button
          key={item}
          type="button"
          onClick={() => onPickRecent(item)}
          className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] text-foreground transition-colors hover:bg-accent"
        >
          <Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{item}</span>
        </button>
      ))}
    </div>
  );
}

/** Выразительное немерцающее пустое состояние с иконкой и сбросом фильтров в духе ClickUp (#1259). */
export function SearchEmptyState({
  hint,
  suggestSmart = false,
  hasActiveFilters = false,
  onResetFilters,
}: {
  hint: SearchHint | null;
  /** В обычном поиске при доступном умном подсказывает нажать кнопку «Умный поиск». */
  suggestSmart?: boolean;
  /** Показывает кнопку «Сбросить фильтры» прямо по центру, если активен хоть один фильтр. */
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
}) {
  return (
    <div
      data-testid="search-empty-state"
      className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
    >
      <span className="flex size-12 items-center justify-center rounded-2xl border border-border/70 bg-muted/45 text-muted-foreground">
        <SearchX className="size-5" strokeWidth={1.6} aria-hidden />
      </span>
      <div className="flex flex-col gap-1">
        <p className="text-[15px] font-semibold text-foreground">
          {hint === 'index_empty' ? ui.search.hintIndexEmpty : ui.search.emptyTitle}
        </p>
        <p className="text-[13px] text-muted-foreground">
          {hint === 'stopwords'
            ? ui.search.hintStopwords
            : suggestSmart
              ? ui.search.emptyInstantHint
              : ui.search.emptyHint}
        </p>
      </div>
      {hasActiveFilters && onResetFilters ? (
        <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
          {ui.search.filters.reset}
        </Button>
      ) : null}
    </div>
  );
}

/** Состояние ошибки или таймаута с кнопкой повтора. */
export function SearchErrorState({ timeout, onRetry }: { timeout: boolean; onRetry: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-12 text-center">
      <p className="text-[14px] font-medium text-foreground">
        {timeout ? ui.search.timeoutTitle : ui.search.errorTitle}
      </p>
      <p className="text-[13px] text-muted-foreground">
        {timeout ? ui.search.timeoutHint : ui.search.errorHint}
      </p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        {ui.search.retry}
      </Button>
    </div>
  );
}

/** Нижняя полоса окна поиска: мобильный чип «Умный поиск» или десктопный подвал. */
export function SearchCommandFooter(props: {
  isMobile: boolean;
  canRunSmart: boolean;
  smartActive: boolean;
  smartLoading: boolean;
  onRunSmart: () => void;
  semanticAvailable: boolean;
  total: number;
  totalCapped: boolean;
  tookMs: number | null;
  hasQuery: boolean;
}) {
  return props.isMobile ? (
    <MobileSmartSearchChip
      available={props.canRunSmart}
      active={props.smartActive}
      loading={props.smartLoading}
      onRun={props.onRunSmart}
    />
  ) : (
    <SearchFooter
      semanticAvailable={props.semanticAvailable}
      total={props.total}
      totalCapped={props.totalCapped}
      tookMs={props.tookMs}
      hasQuery={props.hasQuery}
    />
  );
}
export function SearchFooter({
  semanticAvailable,
  total,
  totalCapped,
  tookMs,
  hasQuery,
}: {
  semanticAvailable: boolean;
  total: number;
  totalCapped: boolean;
  tookMs: number | null;
  hasQuery: boolean;
}) {
  return (
    <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 bg-muted/15 px-4 py-2.5 text-[11.5px] text-muted-foreground md:px-5">
      <div className="hidden flex-wrap items-center gap-3.5 md:flex">
        <span className="inline-flex items-center gap-1.5">
          <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] leading-none">
            ↑↓
          </kbd>
          <span>{ui.search.footer.navigate}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] leading-none">
            Enter
          </kbd>
          <span>{ui.search.footer.open}</span>
        </span>
        {semanticAvailable ? (
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] leading-none">
              Ctrl+Enter
            </kbd>
            <span>{ui.search.footer.semantic}</span>
          </span>
        ) : null}
        <span className="hidden items-center gap-1.5 sm:inline-flex">
          <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] leading-none">
            Esc
          </kbd>
          <span>{ui.search.footer.close}</span>
        </span>
      </div>
      {hasQuery && tookMs !== null ? (
        <span className="shrink-0 font-mono tabular-nums">
          {ui.search.footer.foundPrefix} {total}
          {totalCapped ? '+' : ''} · {tookMs} {ui.search.footer.msSuffix}
        </span>
      ) : null}
    </footer>
  );
}
