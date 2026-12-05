import { AlertTriangle, Clock, Sparkles } from 'lucide-react';
import type { SearchHint } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';

/** Скелетон выдачи на время первого ответа `mode=semantic` без скачка высоты. */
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

/** Ненавязчивая плашка при мягком откате `semantic → instant`. */
export function SearchDegradedBanner() {
  return (
    <div
      role="status"
      data-testid="search-degraded-banner"
      className="flex shrink-0 items-center gap-2 border-b border-warning/25 bg-warning-soft px-4 py-1.5 text-[12px] text-warning"
    >
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
      <span>{ui.search.mode.degradedBanner}</span>
    </div>
  );
}

/** Начальный экран при пустом поле: недавние запросы или стартовая подсказка. */
export function SearchStartState({
  recentItems,
  semanticAvailable,
  onPickRecent,
}: {
  recentItems: readonly string[];
  semanticAvailable: boolean;
  onPickRecent: (text: string) => void;
}) {
  if (recentItems.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 py-12 text-center">
        <p className="text-[14px] text-muted-foreground">{ui.search.startHint}</p>
        {semanticAvailable ? (
          <p className="text-[12px] text-muted-foreground/80">{ui.search.startSemanticHint}</p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 p-2">
      <div className="px-2 py-1 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        {ui.search.recent}
      </div>
      {recentItems.map((item) => (
        <button
          key={item}
          type="button"
          onClick={() => onPickRecent(item)}
          className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-foreground transition-colors hover:bg-accent"
        >
          <Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{item}</span>
        </button>
      ))}
    </div>
  );
}

/** Пустая выдача: в `instant` при доступном `semantic` предлагает запуск «По смыслу». */
export function SearchEmptyState({
  hint,
  canOfferSemantic,
  onTrySemantic,
}: {
  hint: SearchHint | null;
  canOfferSemantic: boolean;
  onTrySemantic: () => void;
}) {
  if (canOfferSemantic && hint !== 'index_empty') {
    return (
      <div
        data-testid="search-empty-semantic-cta"
        className="mx-auto my-10 flex max-w-md flex-col items-center gap-3 rounded-2xl border border-primary/25 bg-primary/[0.04] px-6 py-6 text-center"
      >
        <span className="flex size-9 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-[14px] font-semibold text-foreground">
            {ui.search.emptySemanticTitle}
          </p>
          <p className="text-[13px] text-muted-foreground">{ui.search.emptySemanticHint}</p>
        </div>
        <Button type="button" size="sm" onClick={onTrySemantic}>
          <Sparkles className="size-3.5" aria-hidden />
          <span>{ui.search.emptySemanticAction}</span>
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-12 text-center">
      <p className="text-[14px] font-medium text-foreground">
        {hint === 'index_empty' ? ui.search.hintIndexEmpty : ui.search.emptyTitle}
      </p>
      <p className="text-[13px] text-muted-foreground">
        {hint === 'stopwords' ? ui.search.hintStopwords : ui.search.emptyHint}
      </p>
    </div>
  );
}

/** Состояние ошибки или таймаута с кнопкой повтора. */
export function SearchErrorState({ timeout, onRetry }: { timeout: boolean; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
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

/** Подвал окна с подсказками клавиш и сводкой времени ответа. */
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
    <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-4 py-2 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[10px] leading-none">
            ↑↓
          </kbd>
          <span>{ui.search.footer.navigate}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[10px] leading-none">
            Enter
          </kbd>
          <span>{ui.search.footer.open}</span>
        </span>
        {semanticAvailable ? (
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[10px] leading-none">
              Ctrl+Enter
            </kbd>
            <span>{ui.search.footer.semantic}</span>
          </span>
        ) : null}
        <span className="hidden items-center gap-1 sm:inline-flex">
          <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[10px] leading-none">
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
