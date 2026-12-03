import type { DashboardPeriod } from '@nodus/contracts';

import { companyDate } from '../time/company-time.js';

/** Границы текущего и предыдущего окна для расчёта BI-метрик и дельт (#1201). */
export interface PeriodBounds {
  /** Начало текущего периода (null для `'all'`). */
  from: Date | null;
  /** Конец текущего периода (текущий момент). */
  to: Date;
  /** Начало предыдущего периода той же длины (null для `'all'`). */
  prevFrom: Date | null;
  /** Конец предыдущего периода (= `from`, null для `'all'`). */
  prevTo: Date | null;
  /** Длительность окна в днях (null для `'all'`). */
  days: number | null;
}

const PERIOD_DAYS: Record<Exclude<DashboardPeriod, 'all'>, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '365d': 365,
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Вычисляет 7-дневное окно для кросс-фильтра по неделе (`weekStart: YYYY-MM-DD`, #1201). */
export function resolveWeekBounds(weekStart: string): PeriodBounds {
  const from = new Date(`${weekStart}T00:00:00.000Z`);
  const to = new Date(from.getTime() + 7 * DAY_MS - 1);
  return { from, to, prevFrom: null, prevTo: null, days: 7 };
}

/** Вычисляет границы текущего и сравнительного периода относительно `now`. */
export function resolvePeriodBounds(period: DashboardPeriod, now = new Date()): PeriodBounds {
  if (period === 'all') {
    return { from: null, to: now, prevFrom: null, prevTo: null, days: null };
  }
  const days = PERIOD_DAYS[period];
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

/** ISO-неделя `ГГГГ-WNN` (UTC) и короткая подпись вида `02.12` (начало недели — понедельник). */
export function weekBucketStart(date: Date): { key: string; label: string } {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7; // 1..7 (Пн..Вс)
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
