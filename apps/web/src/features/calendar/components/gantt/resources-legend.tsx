import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Легенда диаграммы Ганта ресурсов (#470) — полный визуальный аналог `AbsencesLegend`:
 * показывает стили полос (подтверждено, на согласовании, закрытая бронь) и подсказку
 * о жесте протяжки по строке для быстрого бронирования.
 */
export function ResourcesLegend({ hint }: { hint?: string }) {
  const t = ui.calendar.resources;
  return (
    <ul
      aria-label={t.legendLabel}
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-6 py-2 text-xs text-secondary-foreground"
    >
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="h-3 w-5 rounded-sm border border-primary/40 bg-primary/15" />
        {t.legendConfirmed}
      </li>
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden
          className="h-3 w-5 rounded-sm border border-dashed border-primary/50 bg-transparent"
        />
        {t.legendPending}
      </li>
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden
          className="h-3 w-5 rounded-sm border border-border bg-muted/60"
          style={{
            backgroundImage:
              'repeating-linear-gradient(135deg, transparent 0 3px, color-mix(in oklab, var(--muted-foreground) 18%, transparent) 3px 6px)',
          }}
        />
        {t.legendHidden}
      </li>
      {hint ? <li className={cn('ml-auto text-muted-foreground')}>{hint}</li> : null}
    </ul>
  );
}
