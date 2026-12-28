import type { WidgetQueryResult } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import {
  buildLaborByUserResult,
  buildLaborTrendResult,
  buildOvertimeByUserResult,
} from './tasks-dashboard-labor.js';
import { appendLiveTimerRows, loadOpenTimerRows } from './tasks-dashboard-live-time.provider.js';

/** Потолок глубины окна (730 дней) при `period='all'` для защиты от OOM DoS. */
const MAX_LABOR_WINDOW_MS = 730 * 24 * 60 * 60 * 1000;

/**
 * Вычисляет метрики трудозатрат и переработок (`labor_hours_trend`,
 * `labor_by_user`, `overtime_by_user`) с серверной SQL-агрегацией `groupBy`
 * в PostgreSQL, живым учётом открытых/приостановленных таймеров (#1974)
 * и потолком окна для `period='all'` (#1201).
 */
export async function executeLaborMetricQuery(
  prisma: PrismaService,
  profiles: UserProfileReader,
  metric: 'labor_hours_trend' | 'labor_by_user' | 'overtime_by_user',
  kind: 'chart' | 'leaderboard',
  limit: number,
  closedTimeWhere: (from: Date | null, to: Date) => Prisma.TimeEntryWhereInput,
  bounds: ReturnType<typeof resolvePeriodBounds>,
  generatedAt: string,
  openTimeWhere?: (from: Date | null, to: Date) => Prisma.TimeEntryWhereInput,
): Promise<WidgetQueryResult> {
  const effectiveFrom = bounds.from ?? new Date(bounds.to.getTime() - MAX_LABOR_WINDOW_MS);
  const timeWhere = closedTimeWhere(effectiveFrom, bounds.to);
  const liveWhere = openTimeWhere?.(effectiveFrom, bounds.to);

  if (metric === 'labor_hours_trend') {
    const [grouped, liveRows] = await Promise.all([
      prisma.timeEntry.groupBy({
        by: ['date'],
        where: timeWhere,
        _sum: { minutes: true },
      }),
      loadOpenTimerRows(prisma, liveWhere),
    ]);
    const rows = appendLiveTimerRows(
      grouped.map((g) => ({
        userId: '',
        projectId: null,
        minutes: g._sum.minutes ?? 0,
        date: g.date,
      })),
      liveRows,
    );
    return buildLaborTrendResult(rows, generatedAt);
  }

  if (metric === 'labor_by_user') {
    const [grouped, liveRows] = await Promise.all([
      prisma.timeEntry.groupBy({
        by: ['userId'],
        where: timeWhere,
        _sum: { minutes: true },
      }),
      loadOpenTimerRows(prisma, liveWhere),
    ]);
    const rows = appendLiveTimerRows(
      grouped.map((g) => ({
        userId: g.userId,
        projectId: null,
        minutes: g._sum.minutes ?? 0,
        date: bounds.to,
      })),
      liveRows,
    );
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const refs = await profiles.findRefs(userIds);
    const refMap = new Map(refs.map((r) => [r.id, r]));
    return buildLaborByUserResult(rows, refMap, kind, limit, generatedAt);
  }

  const [groupedByDay, liveRows] = await Promise.all([
    prisma.timeEntry.groupBy({
      by: ['userId', 'date'],
      where: timeWhere,
      _sum: { minutes: true },
    }),
    loadOpenTimerRows(prisma, liveWhere),
  ]);
  const rows = appendLiveTimerRows(
    groupedByDay.map((g) => ({
      userId: g.userId,
      projectId: null,
      minutes: g._sum.minutes ?? 0,
      date: g.date,
    })),
    liveRows,
  );
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const [refs, workRates] = await Promise.all([
    profiles.findRefs(userIds),
    profiles.findWorkRates?.(userIds) ?? Promise.resolve(new Map<string, number>()),
  ]);
  const refMap = new Map(refs.map((r) => [r.id, r]));
  return buildOvertimeByUserResult(rows, workRates, refMap, kind, limit, generatedAt);
}
