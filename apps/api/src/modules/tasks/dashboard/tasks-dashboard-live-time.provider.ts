import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { timerMinutesOf } from '../time/timer-math.js';
import type { ClosedTimeEntryRow } from './tasks-dashboard-labor.js';

/** Потолок выборки одновременно открытых таймеров компании (защита от OOM). */
const MAX_OPEN_TIMERS = 500;

/** Вычисленный на лету вклад одного открытого (идущего или на паузе) таймера (#1974). */
export interface LiveOpenTimerRow {
  userId: string;
  projectId: string | null;
  minutes: number;
  date: Date;
}

/**
 * Вычисляет эффективные минуты записи `time_entries` на лету в SQL (#1974):
 * для ручных и закрытых — `minutes`; для открытого (идущего или на паузе) таймера —
 * `accumulated_seconds` + текущий сегмент (если не на паузе) с потолком 1440 мин.
 */
export function effectiveTimeEntryMinutesSql(alias: 'te' | 'te_rls' | 'te_open'): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`CASE
    WHEN ${a}."method" = 'timer' AND ${a}."ended_at" IS NULL THEN
      LEAST(1440, ROUND(
        GREATEST(
          0,
          COALESCE(${a}."accumulated_seconds", 0) +
          CASE
            WHEN ${a}."paused_at" IS NULL AND ${a}."started_at" IS NOT NULL
              THEN FLOOR(EXTRACT(EPOCH FROM (NOW() - ${a}."started_at")))
            ELSE 0
          END
        ) / 60.0
      )::int)
    ELSE ${a}."minutes"
  END`;
}

/**
 * Загружает открытые таймеры поверх того же 4-уровневого RLS-предиката `where`
 * и вычисляет их эффективные минуты на момент `now` канонической `timerMinutesOf`
 * (учитывает `running`, `paused` и потолок 24 ч, #1974).
 */
export async function loadOpenTimerRows(
  prisma: PrismaService,
  where: Prisma.TimeEntryWhereInput | undefined,
  now: Date = new Date(),
): Promise<LiveOpenTimerRow[]> {
  if (!where || typeof prisma.timeEntry?.findMany !== 'function') return [];
  const rows = await prisma.timeEntry.findMany({
    where,
    select: {
      userId: true,
      projectId: true,
      date: true,
      startedAt: true,
      pausedAt: true,
      accumulatedSeconds: true,
      task: { select: { projectId: true } },
    },
    take: MAX_OPEN_TIMERS,
  });
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const out: LiveOpenTimerRow[] = [];
  for (const row of rows) {
    if (!row.startedAt) continue;
    const minutes = timerMinutesOf(
      {
        startedAt: row.startedAt,
        pausedAt: row.pausedAt,
        accumulatedSeconds: row.accumulatedSeconds,
      },
      now,
    );
    if (minutes <= 0) continue;
    out.push({
      userId: row.userId,
      projectId: row.projectId ?? row.task?.projectId ?? null,
      minutes,
      date: row.date,
    });
  }
  return out;
}

/** Возвращает сумму минут закрытых записей и открытых таймеров за одно окно дат (#1974). */
export async function sumClosedAndOpenMinutes(
  prisma: PrismaService,
  closedWhere: Prisma.TimeEntryWhereInput,
  openWhere: Prisma.TimeEntryWhereInput,
  now: Date = new Date(),
): Promise<number> {
  const [agg, openRows] = await Promise.all([
    prisma.timeEntry.aggregate({ where: closedWhere, _sum: { minutes: true } }),
    loadOpenTimerRows(prisma, openWhere, now),
  ]);
  return (agg._sum.minutes ?? 0) + openRows.reduce((acc, row) => acc + row.minutes, 0);
}

/** Объединяет закрытые агрегаты и живые таймеры в общий список строк `ClosedTimeEntryRow`. */
export function appendLiveTimerRows(
  closed: readonly ClosedTimeEntryRow[],
  live: readonly LiveOpenTimerRow[],
): ClosedTimeEntryRow[] {
  if (live.length === 0) return [...closed];
  return [...closed, ...live];
}

/** Суммирует минуты по пользователям с учётом живых таймеров (для `labor_plan_vs_fact` и отделов). */
export function mergeMinutesByUser(
  closed: readonly { userId: string; minutes: number }[],
  live: readonly LiveOpenTimerRow[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of closed) {
    map.set(row.userId, (map.get(row.userId) ?? 0) + row.minutes);
  }
  for (const row of live) {
    map.set(row.userId, (map.get(row.userId) ?? 0) + row.minutes);
  }
  return map;
}

/** Суммирует минуты по проектам с учётом живых таймеров (для `projects_top_hours`). */
export function mergeMinutesByProject(
  closed: readonly { projectId: string; minutes: number }[],
  live: readonly LiveOpenTimerRow[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of closed) {
    map.set(row.projectId, (map.get(row.projectId) ?? 0) + row.minutes);
  }
  for (const row of live) {
    if (!row.projectId) continue;
    map.set(row.projectId, (map.get(row.projectId) ?? 0) + row.minutes);
  }
  return map;
}
