import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/** Чип/подпись сводного показателя папки (доля, число/часы, флаг). */
export function SummaryValueSpan({
  variant,
  mono = false,
  text,
}: {
  variant: 'table' | 'tree' | 'panel';
  mono?: boolean;
  text: string;
}) {
  return (
    <span
      className={cn(
        mono && 'font-mono tabular-nums',
        variant === 'tree'
          ? 'inline-flex h-5 shrink-0 items-center rounded-md border border-border/70 bg-accent/50 px-1.5 text-[11px] leading-none text-foreground'
          : 'text-xs text-foreground',
      )}
    >
      {text}
    </span>
  );
}

/** Приводит скалярное значение сводного показателя папки к отображаемой строке. */
export function formatIndicatorScalar(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') return raw.length > 0 ? raw : null;
  if (typeof raw === 'number') return String(raw);
  if (typeof raw === 'boolean') {
    return raw ? ui.nodeKinds.indicators.yes : ui.nodeKinds.indicators.no;
  }
  if (typeof raw === 'object' && 'amount' in raw) {
    return String((raw as { amount: number }).amount);
  }
  return String(raw);
}
