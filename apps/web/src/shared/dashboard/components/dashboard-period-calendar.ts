import { ui, type DashboardCustomRange, type DashboardPeriod } from '@nodus/contracts';

/** Распознанное календарное состояние выбранного периода (день, неделя, месяц, год или произвольный интервал). */
export type CalendarSelection =
  | { kind: 'day'; date: string }
  | { kind: 'week'; from: string; to: string }
  | { kind: 'month'; year: number; monthIndex: number }
  | { kind: 'year'; year: number }
  | { kind: 'custom'; from: string; to: string }
  | null;

/** Сдвигает календарную дату `YYYY-MM-DD` на `deltaDays` суток. */
function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y = 1970, m = 1, d = 1] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/** Возвращает локальную календарную дату `YYYY-MM-DD` для `now`. */
function localIsoDate(now: Date): string {
  const y = String(now.getFullYear()).padStart(4, '0');
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Возвращает понедельник календарной недели (пн–вс) для даты `YYYY-MM-DD`. */
function isoWeekMonday(isoDate: string): string {
  const [y = 1970, m = 1, d = 1] = isoDate.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  return shiftIsoDate(isoDate, -(day - 1));
}

/** Возвращает диапазон одного календарного дня `YYYY-MM-DD..YYYY-MM-DD`. */
export function dayRange(isoDate: string): DashboardCustomRange {
  return { from: isoDate, to: isoDate };
}

/** Возвращает диапазон календарной недели пн–вс для любого дня внутри неё. */
export function weekRange(isoDate: string): DashboardCustomRange {
  const monday = isoWeekMonday(isoDate);
  return { from: monday, to: shiftIsoDate(monday, 6) };
}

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

/** Распознаёт один день, полную календарную неделю (пн–вс), месяц или год в `customRange`. */
export function parseCalendarSelection(
  period: DashboardPeriod,
  customRange?: DashboardCustomRange,
): CalendarSelection {
  if (period !== 'custom' || !customRange?.from || !customRange?.to) return null;
  const fromMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(customRange.from);
  const toMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(customRange.to);
  if (!fromMatch || !toMatch) return { kind: 'custom', from: customRange.from, to: customRange.to };

  if (customRange.from === customRange.to) {
    return { kind: 'day', date: customRange.from };
  }

  const fy = Number(fromMatch[1]);
  const fm = Number(fromMatch[2]);
  const fd = Number(fromMatch[3]);
  const ty = Number(toMatch[1]);
  const tm = Number(toMatch[2]);
  const td = Number(toMatch[3]);

  const fromDow = new Date(Date.UTC(fy, fm - 1, fd)).getUTCDay() || 7;
  if (fromDow === 1 && shiftIsoDate(customRange.from, 6) === customRange.to) {
    return { kind: 'week', from: customRange.from, to: customRange.to };
  }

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

/** Вычисляет следующий/предыдущий календарный день, неделю, месяц или год для стрелок `←/→`. */
export function stepCalendarRange(
  globalPeriod: DashboardPeriod,
  parsed: CalendarSelection,
  delta: -1 | 1,
  now: Date = new Date(),
): { nextYear: number; range: DashboardCustomRange } {
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const todayIso = localIsoDate(now);

  if (parsed?.kind === 'day' || globalPeriod === 'today' || globalPeriod === 'yesterday') {
    const baseIso =
      parsed?.kind === 'day'
        ? parsed.date
        : globalPeriod === 'yesterday'
          ? shiftIsoDate(todayIso, -1)
          : todayIso;
    const nextIso = shiftIsoDate(baseIso, delta);
    return { nextYear: Number(nextIso.slice(0, 4)), range: dayRange(nextIso) };
  }

  if (parsed?.kind === 'week' || globalPeriod === 'this_week' || globalPeriod === 'prev_week') {
    const baseMonday =
      parsed?.kind === 'week'
        ? parsed.from
        : globalPeriod === 'prev_week'
          ? shiftIsoDate(isoWeekMonday(todayIso), -7)
          : isoWeekMonday(todayIso);
    const nextMonday = shiftIsoDate(baseMonday, delta * 7);
    return {
      nextYear: Number(nextMonday.slice(0, 4)),
      range: { from: nextMonday, to: shiftIsoDate(nextMonday, 6) },
    };
  }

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

const STEPPABLE_PRESETS = new Set<DashboardPeriod>([
  'today',
  'yesterday',
  'this_week',
  'prev_week',
  'this_month',
  'prev_month',
  'this_year',
  'prev_year',
]);

/** Проверяет, поддерживают ли стрелки `←/→` перелистывание выбранного периода. */
export function isSteppableCalendarPeriod(
  globalPeriod: DashboardPeriod,
  parsed: CalendarSelection,
): boolean {
  return (
    parsed?.kind === 'day' ||
    parsed?.kind === 'week' ||
    parsed?.kind === 'month' ||
    parsed?.kind === 'year' ||
    STEPPABLE_PRESETS.has(globalPeriod)
  );
}

/** Формирует человекочитаемую подпись кнопки-триггера выбора периода. */
export function formatPeriodTriggerLabel(
  globalPeriod: DashboardPeriod,
  parsed: CalendarSelection,
  now: Date = new Date(),
): string {
  if (parsed?.kind === 'day') return formatRuDate(parsed.date);
  if (parsed?.kind === 'week') {
    return `${formatRuDate(parsed.from).slice(0, 5)} – ${formatRuDate(parsed.to)}`;
  }
  if (parsed?.kind === 'month') {
    const mName = ui.reports.filters.monthsFull[parsed.monthIndex] ?? '';
    return `${mName} ${parsed.year}`;
  }
  if (parsed?.kind === 'year') return `${parsed.year} ${ui.reports.filters.yearSuffix}`;
  if (parsed?.kind === 'custom') return `${formatRuDate(parsed.from)} – ${formatRuDate(parsed.to)}`;
  if (globalPeriod === 'this_month') {
    const mName = ui.reports.filters.monthsFull[now.getMonth()] ?? '';
    return `${mName} ${now.getFullYear()}`;
  }
  if (globalPeriod === 'prev_month') {
    const prev = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1, 1));
    const mName = ui.reports.filters.monthsFull[prev.getUTCMonth()] ?? '';
    return `${mName} ${prev.getUTCFullYear()}`;
  }
  return ui.home.dashboard.periods[globalPeriod];
}
