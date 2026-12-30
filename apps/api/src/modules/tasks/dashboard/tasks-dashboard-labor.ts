import type { ChartPoint, LeaderboardRow, UserRef, WidgetQueryResult } from '@nodus/contracts';

import { weekBucketStart } from '../../../core/ports/dashboard-period.js';

/** Запись закрытых трудозатрат (включает ручные `method='manual'` и завершённые таймеры). */
export interface ClosedTimeEntryRow {
  userId: string;
  projectId: string | null;
  minutes: number;
  date: Date;
}

const MINUTES_PER_FULL_DAY = 480;

/** Агрегация списанного времени по неделям в точных минутах (график трудозатрат команды, #2070). */
export function buildLaborTrendResult(
  entries: readonly ClosedTimeEntryRow[],
  generatedAt: string,
): WidgetQueryResult {
  if (entries.length === 0) return { status: 'empty', generatedAt, data: null };
  const buckets = new Map<string, { label: string; minutes: number }>();
  let totalMinutes = 0;
  for (const row of entries) {
    totalMinutes += row.minutes;
    const b = weekBucketStart(row.date);
    const existing = buckets.get(b.key);
    if (existing) existing.minutes += row.minutes;
    else buckets.set(b.key, { label: b.label, minutes: row.minutes });
  }
  const points: ChartPoint[] = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => ({
      key,
      label: item.label,
      value: Math.round(item.minutes),
    }));
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      valueFormat: 'duration_minutes',
      points,
      total: Math.round(totalMinutes),
    },
  };
}

/**
 * Рейтинг переработок сверх дневной нормы (`8 ч × workRate`) по сотрудникам (#1201 В4).
 * Суммирует списанные минуты каждого сотрудника в пределах календарного дня и
 * берёт превышение над `round(480 * workRate)` (при `workRate === null` ставка = 1.0).
 */
export function buildOvertimeByUserResult(
  entries: readonly ClosedTimeEntryRow[],
  workRates: ReadonlyMap<string, number>,
  userRefs: ReadonlyMap<string, UserRef>,
  kind: 'chart' | 'leaderboard',
  limit: number,
  generatedAt: string,
): WidgetQueryResult {
  const byUserDay = new Map<string, number>();
  for (const row of entries) {
    const dayKey = `${row.userId}|${row.date.toISOString().slice(0, 10)}`;
    byUserDay.set(dayKey, (byUserDay.get(dayKey) ?? 0) + row.minutes);
  }
  const overtimeByUser = new Map<string, number>();
  for (const [key, dayMinutes] of byUserDay.entries()) {
    const userId = key.split('|')[0]!;
    const rate = workRates.get(userId) ?? 1;
    const norm = Math.round(MINUTES_PER_FULL_DAY * rate);
    const extra = dayMinutes - norm;
    if (extra > 0) {
      overtimeByUser.set(userId, (overtimeByUser.get(userId) ?? 0) + extra);
    }
  }
  const sorted = [...overtimeByUser.entries()]
    .map(([userId, mins]) => ({ userId, minutes: Math.round(mins) }))
    .filter((item) => item.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, limit);

  if (sorted.length === 0) return { status: 'empty', generatedAt, data: null };
  return formatUserDurations(sorted, userRefs, kind, generatedAt);
}

/** Рейтинг сотрудников по общему списанному времени за период в точных минутах (#2070). */
export function buildLaborByUserResult(
  entries: readonly ClosedTimeEntryRow[],
  userRefs: ReadonlyMap<string, UserRef>,
  kind: 'chart' | 'leaderboard',
  limit: number,
  generatedAt: string,
): WidgetQueryResult {
  const byUser = new Map<string, number>();
  for (const row of entries) {
    byUser.set(row.userId, (byUser.get(row.userId) ?? 0) + row.minutes);
  }
  const sorted = [...byUser.entries()]
    .map(([userId, mins]) => ({ userId, minutes: Math.round(mins) }))
    .filter((item) => item.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, limit);

  if (sorted.length === 0) return { status: 'empty', generatedAt, data: null };
  return formatUserDurations(sorted, userRefs, kind, generatedAt);
}

/** Упаковывает рейтинг или график по сотрудникам в формат длительности `duration_minutes`. */
function formatUserDurations(
  sorted: { userId: string; minutes: number }[],
  userRefs: ReadonlyMap<string, UserRef>,
  kind: 'chart' | 'leaderboard',
  generatedAt: string,
): WidgetQueryResult {
  if (kind === 'leaderboard') {
    const rows: LeaderboardRow[] = sorted.map((item) => {
      const user = userRefs.get(item.userId);
      return {
        id: item.userId,
        label: user?.displayName ?? 'Сотрудник',
        value: item.minutes,
        valueFormat: 'duration_minutes',
        user,
      };
    });
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'leaderboard', valueFormat: 'duration_minutes', rows },
    };
  }
  const points: ChartPoint[] = sorted.map((item) => ({
    key: item.userId,
    label: userRefs.get(item.userId)?.displayName ?? 'Сотрудник',
    value: item.minutes,
  }));
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      valueFormat: 'duration_minutes',
      points,
      total: sorted.reduce((acc, i) => acc + i.minutes, 0),
    },
  };
}
