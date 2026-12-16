import type { DashboardCustomRange, DashboardPeriod } from '@nodus/contracts';

/** Распознанное календарное состояние выбранного периода (месяц, год или произвольный интервал). */
export type CalendarSelection =
  | { kind: 'month'; year: number; monthIndex: number }
  | { kind: 'year'; year: number }
  | { kind: 'custom'; from: string; to: string }
  | null;

/** Возвращает `YYYY-MM-DD` первого и последнего дня календарного месяца (`monthIndex` 0..11). */
export function monthRange(year: number, monthIndex: number): DashboardCustomRange {
  const mm = String(monthIndex + 1).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return {
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
  };
}

/** Возвращает `YYYY-01-01..YYYY-12-31` для полного календарного года. */
export function yearRange(year: number): DashboardCustomRange {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

/** Список ближайших календарных лет вокруг опорного года для вкладки «Год». */
export function yearChoicesAround(year: number): number[] {
  return [year - 3, year - 2, year - 1, year, year + 1, year + 2];
}

/** Распознаёт полный календарный месяц или год в произвольном диапазоне `customRange`. */
export function parseCalendarSelection(
  period: DashboardPeriod,
  customRange?: DashboardCustomRange,
): CalendarSelection {
  if (period !== 'custom' || !customRange?.from || !customRange?.to) return null;
  const fromMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(customRange.from);
  const toMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(customRange.to);
  if (!fromMatch || !toMatch) return { kind: 'custom', from: customRange.from, to: customRange.to };

  const fy = Number(fromMatch[1]);
  const fm = Number(fromMatch[2]);
  const fd = Number(fromMatch[3]);
  const ty = Number(toMatch[1]);
  const tm = Number(toMatch[2]);
  const td = Number(toMatch[3]);

  if (fy === ty && fm === 1 && fd === 1 && tm === 12 && td === 31) {
    return { kind: 'year', year: fy };
  }
  if (fy === ty && fm === tm && fd === 1) {
    const lastDay = new Date(Date.UTC(fy, fm, 0)).getUTCDate();
    if (td === lastDay) return { kind: 'month', year: fy, monthIndex: fm - 1 };
  }
  return { kind: 'custom', from: customRange.from, to: customRange.to };
}

/** Форматирует `YYYY-MM-DD` в `DD.MM.YYYY` для короткой подписи диапазона. */
export function formatRuDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** Вычисляет следующий/предыдущий календарный месяц или год для стрелок `←/→`. */
export function stepCalendarRange(
  globalPeriod: DashboardPeriod,
  parsed: CalendarSelection,
  delta: -1 | 1,
  now: Date = new Date(),
): { nextYear: number; range: DashboardCustomRange } {
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  if (parsed?.kind === 'year' || globalPeriod === 'this_year' || globalPeriod === 'prev_year') {
    const baseYear =
      parsed?.kind === 'year'
        ? parsed.year
        : globalPeriod === 'prev_year'
          ? currentYear - 1
          : currentYear;
    const nextYear = baseYear + delta;
    return { nextYear, range: yearRange(nextYear) };
  }
  const baseYear =
    parsed?.kind === 'month'
      ? parsed.year
      : globalPeriod === 'prev_month' && currentMonth === 0
        ? currentYear - 1
        : currentYear;
  const baseMonth =
    parsed?.kind === 'month'
      ? parsed.monthIndex
      : globalPeriod === 'prev_month'
        ? (currentMonth + 11) % 12
        : currentMonth;
  const nextDate = new Date(Date.UTC(baseYear, baseMonth + delta, 1));
  const nextYear = nextDate.getUTCFullYear();
  return { nextYear, range: monthRange(nextYear, nextDate.getUTCMonth()) };
}
