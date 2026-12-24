import type { DashboardCustomRange, DashboardPeriod } from '@nodus/contracts';

import { companyDate, companyDayBounds } from '../time/company-time.js';

/** Границы текущего и предыдущего окна для расчёта BI-метрик и дельт (#1201, #1466). */
export interface PeriodBounds {
  /** Начало текущего периода (null для `'all'`). */
  from: Date | null;
  /** Конец текущего периода. */
  to: Date;
  /** Начало предыдущего периода той же длины (null для `'all'`). */
  prevFrom: Date | null;
  /** Конец предыдущего периода (= `from`, null для `'all'`). */
  prevTo: Date | null;
  /** Длительность окна в днях (null для `'all'`). */
  days: number | null;
}

const FIXED_PERIOD_DAYS: Partial<Record<DashboardPeriod, number>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '365d': 365,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Сдвигает календарную дату `YYYY-MM-DD` на `deltaDays` суток. */
function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y = 1970, m = 1, d = 1] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/** Возвращает понедельник календарной недели `YYYY-MM-DD` (пн–вс) для даты `isoDate`. */
function isoWeekStart(isoDate: string): string {
  const [y = 1970, m = 1, d = 1] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  return shiftIsoDate(isoDate, -(day - 1));
}

/**
 * Переводит границы периода (`from..to`) в точные календарные даты компании для
 * PostgreSQL-колонок типа `DATE` (`@db.Date`, например `time_entries.date`, #1843):
 * исключает сдвиг суток из-за часового пояса (`UTC+3`) при сравнении с `TIMESTAMPTZ`.
 */
export function toCompanyDateBounds(
  from: Date | null,
  to: Date,
  opts?: { exclusiveEnd?: boolean },
): { from: Date | null; to: Date; fromIso: string | null; toIso: string } {
  const fromIso = from ? companyDate(from) : null;
  const endSample = opts?.exclusiveEnd ? new Date(to.getTime() - 1) : to;
  const toIso = companyDate(endSample);
  return {
    from: fromIso ? new Date(`${fromIso}T00:00:00.000Z`) : null,
    to: new Date(`${toIso}T00:00:00.000Z`),
    fromIso,
    toIso,
  };
}

/** Возвращает 1-е число месяца `YYYY-MM-01` с нормализацией переходов через год (`month <= 0` / `> 12`). */
function isoMonthStart(year: number, month1To12: number): string {
  const d = new Date(Date.UTC(year, month1To12 - 1, 1));
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

/** Вычисляет 7-дневное окно для кросс-фильтра по неделе в часовом поясе компании (`weekStart: YYYY-MM-DD`, #1201). */
export function resolveWeekBounds(weekStart: string): PeriodBounds {
  const endIso = shiftIsoDate(weekStart, 6);
  const { from, to } = companyDayBounds(weekStart, endIso);
  return { from, to, prevFrom: null, prevTo: null, days: 7 };
}

/** Вычисляет границы текущего и сравнительного периода относительно `now` в часовом поясе компании. */
export function resolvePeriodBounds(
  period: DashboardPeriod,
  now = new Date(),
  customRange?: DashboardCustomRange,
): PeriodBounds {
  if (period === 'all') {
    return { from: null, to: now, prevFrom: null, prevTo: null, days: null };
  }
  if (
    period === 'custom' &&
    customRange &&
    ISO_DATE_RE.test(customRange.from) &&
    ISO_DATE_RE.test(customRange.to)
  ) {
    const { from, to } = companyDayBounds(customRange.from, customRange.to);
    if (Number.isFinite(from.getTime()) && Number.isFinite(to.getTime()) && to >= from) {
      const spanMs = Math.max(DAY_MS, to.getTime() - from.getTime() + 1);
      const days = Math.max(1, Math.round(spanMs / DAY_MS));
      const prevStartIso = shiftIsoDate(customRange.from, -days);
      const prevFrom = companyDayBounds(prevStartIso, prevStartIso).from;
      return { from, to, prevFrom, prevTo: from, days };
    }
  }
  if (period === 'today') {
    const todayIso = companyDate(now);
    const yesterdayIso = shiftIsoDate(todayIso, -1);
    const { from, to } = companyDayBounds(todayIso, todayIso);
    const prevFrom = companyDayBounds(yesterdayIso, yesterdayIso).from;
    return { from, to, prevFrom, prevTo: from, days: 1 };
  }
  if (period === 'yesterday') {
    const todayIso = companyDate(now);
    const yesterdayIso = shiftIsoDate(todayIso, -1);
    const prevPrevIso = shiftIsoDate(todayIso, -2);
    const { from, to } = companyDayBounds(yesterdayIso, yesterdayIso);
    const prevFrom = companyDayBounds(prevPrevIso, prevPrevIso).from;
    return { from, to, prevFrom, prevTo: from, days: 1 };
  }
  if (period === 'this_week') {
    const todayIso = companyDate(now);
    const mondayIso = isoWeekStart(todayIso);
    const sundayIso = shiftIsoDate(mondayIso, 6);
    const prevMondayIso = shiftIsoDate(mondayIso, -7);
    const { from, to } = companyDayBounds(mondayIso, sundayIso);
    const prevFrom = companyDayBounds(prevMondayIso, prevMondayIso).from;
    return { from, to, prevFrom, prevTo: from, days: 7 };
  }
  if (period === 'prev_week') {
    const todayIso = companyDate(now);
    const prevMondayIso = shiftIsoDate(isoWeekStart(todayIso), -7);
    const prevSundayIso = shiftIsoDate(prevMondayIso, 6);
    const prevPrevMondayIso = shiftIsoDate(prevMondayIso, -7);
    const { from, to } = companyDayBounds(prevMondayIso, prevSundayIso);
    const prevFrom = companyDayBounds(prevPrevMondayIso, prevPrevMondayIso).from;
    return { from, to, prevFrom, prevTo: from, days: 7 };
  }
  if (period === 'this_month') {
    const todayIso = companyDate(now);
    const [y = 1970, m = 1] = todayIso.split('-').map(Number);
    const currStart = isoMonthStart(y, m);
    const prevStart = isoMonthStart(y, m - 1);
    const from = companyDayBounds(currStart, currStart).from;
    const prevFrom = companyDayBounds(prevStart, prevStart).from;
    const days = Math.max(1, Math.ceil((now.getTime() - from.getTime()) / DAY_MS));
    return { from, to: now, prevFrom, prevTo: from, days };
  }
  if (period === 'prev_month') {
    const todayIso = companyDate(now);
    const [y = 1970, m = 1] = todayIso.split('-').map(Number);
    const currStart = isoMonthStart(y, m);
    const prevStart = isoMonthStart(y, m - 1);
    const prevPrevStart = isoMonthStart(y, m - 2);
    const from = companyDayBounds(prevStart, prevStart).from;
    const to = new Date(companyDayBounds(currStart, currStart).from.getTime() - 1);
    const prevFrom = companyDayBounds(prevPrevStart, prevPrevStart).from;
    const days = Math.max(1, Math.round((to.getTime() - from.getTime() + 1) / DAY_MS));
    return { from, to, prevFrom, prevTo: from, days };
  }
  if (period === 'this_year') {
    const todayIso = companyDate(now);
    const [y = 1970] = todayIso.split('-').map(Number);
    const { from, to } = companyDayBounds(`${y}-01-01`, `${y}-12-31`);
    const prevFrom = companyDayBounds(`${y - 1}-01-01`, `${y - 1}-01-01`).from;
    const days = Math.max(1, Math.round((to.getTime() - from.getTime() + 1) / DAY_MS));
    return { from, to, prevFrom, prevTo: from, days };
  }
  if (period === 'prev_year') {
    const todayIso = companyDate(now);
    const [y = 1970] = todayIso.split('-').map(Number);
    const { from, to } = companyDayBounds(`${y - 1}-01-01`, `${y - 1}-12-31`);
    const prevFrom = companyDayBounds(`${y - 2}-01-01`, `${y - 2}-01-01`).from;
    const days = Math.max(1, Math.round((to.getTime() - from.getTime() + 1) / DAY_MS));
    return { from, to, prevFrom, prevTo: from, days };
  }
  const days = FIXED_PERIOD_DAYS[period] ?? 30;
  const from = new Date(now.getTime() - days * DAY_MS);
  const prevFrom = new Date(from.getTime() - days * DAY_MS);
  return { from, to: now, prevFrom, prevTo: from, days };
}

/** Процент изменения `current` относительно `previous` (null если сравнивать не с чем). */
export function computeDeltaPercent(current: number, previous: number | null): number | null {
  if (previous === null) return null;
  if (previous === 0) return current === 0 ? 0 : 100;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Начало календарной недели `YYYY-MM-DD` (понедельник в поясе компании) и короткая подпись вида `02.12`. */
export function weekBucketStart(date: Date): { key: string; label: string } {
  const iso = companyDate(date);
  const [y = 1970, m = 1, dayNum = 1] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, dayNum));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  const key = d.toISOString().slice(0, 10);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return { key, label: `${dd}.${mm}` };
}

/** Строка календарного дня `YYYY-MM-DD` в часовом поясе компании. */
export function companyTodayIso(now = new Date()): string {
  return companyDate(now);
}
