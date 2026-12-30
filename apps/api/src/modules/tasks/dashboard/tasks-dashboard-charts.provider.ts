import {
  ui,
  type AuthUser,
  type ChartPoint,
  type LeaderboardRow,
  type WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { weekBucketStart, type resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { loadOpenTimerRows, mergeMinutesByProject } from './tasks-dashboard-live-time.provider.js';

/** Потолок сырых строк тренда при `period='all'` для защиты от OOM DoS. */
const MAX_TREND_ROWS = 10_000;

const STATE_LABELS: Record<string, string> = {
  backlog: 'Бэклог',
  active: 'В работе',
  paused: 'На паузе',
  done: 'На утверждении',
  closed: 'Завершена',
};

/**
 * Вычисляет графики и распределения задач по статусам, приоритетам, типам и
 * динамике завершения по неделям (#1201, ADR-0058).
 */
export async function executeTaskChartMetric(
  prisma: PrismaService,
  metric: string,
  kind: 'chart' | 'leaderboard',
  limit: number,
  where: Prisma.TaskWhereInput,
  typeNames: ReadonlyMap<string, string>,
  bounds: ReturnType<typeof resolvePeriodBounds>,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  if (metric === 'tasks_by_status') {
    const grouped = await prisma.task.groupBy({
      by: ['systemState'],
      where,
      _count: { _all: true },
    });
    if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
    const points: ChartPoint[] = grouped
      .map((g) => ({
        key: g.systemState,
        label: STATE_LABELS[g.systemState] ?? g.systemState,
        value: g._count._all,
      }))
      .sort((a, b) => b.value - a.value);
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'chart', points, total: points.reduce((a, b) => a + b.value, 0) },
    };
  }

  if (metric === 'tasks_by_priority') {
    const grouped = await prisma.task.groupBy({
      by: ['priority'],
      where: { AND: [where, { systemState: { not: 'closed' } }] },
      _count: { _all: true },
    });
    if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
    const points: ChartPoint[] = grouped
      .map((g) => ({
        key: g.priority,
        label: ui.tasks.priority[g.priority as keyof typeof ui.tasks.priority] ?? g.priority,
        value: g._count._all,
      }))
      .sort((a, b) => b.value - a.value);
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'chart', points, total: points.reduce((a, b) => a + b.value, 0) },
    };
  }

  if (metric === 'tasks_by_type') {
    const grouped = await prisma.task.groupBy({
      by: ['typeId'],
      where,
      _count: { _all: true },
    });
    if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
    const sorted = grouped
      .map((g) => ({
        id: g.typeId,
        label: typeNames.get(g.typeId) ?? 'Тип задачи',
        value: g._count._all,
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, limit);
    if (kind === 'leaderboard') {
      return {
        status: 'ok',
        generatedAt,
        data: {
          kind: 'leaderboard',
          rows: sorted.map((s) => ({ id: s.id, label: s.label, value: s.value })),
        },
      };
    }
    const points: ChartPoint[] = sorted.map((s) => ({
      key: s.id,
      label: s.label,
      value: s.value,
    }));
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'chart', points, total: points.reduce((a, b) => a + b.value, 0) },
    };
  }

  if (metric === 'tasks_completed_trend') {
    const rows = await prisma.task.findMany({
      where: {
        AND: [
          where,
          { systemState: 'closed' },
          ...(bounds.from ? [{ completedAt: { gte: bounds.from, lte: bounds.to } }] : []),
        ],
      },
      select: { completedAt: true },
      orderBy: { completedAt: 'desc' },
      take: MAX_TREND_ROWS,
    });
    if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
    const buckets = new Map<string, { label: string; value: number }>();
    for (const row of rows) {
      if (!row.completedAt) continue;
      const b = weekBucketStart(row.completedAt);
      const existing = buckets.get(b.key);
      if (existing) existing.value += 1;
      else buckets.set(b.key, { label: b.label, value: 1 });
    }
    const points: ChartPoint[] = [...buckets.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => ({ key, label: item.label, value: item.value }));
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'chart', points, total: rows.length },
    };
  }

  return { status: 'empty', generatedAt, data: null };
}

/**
 * Топ проектов по числу задач или списанным часам (#1201): агрегация идёт
 * на стороне `tasks` поверх уже отфильтрованного `where`, а доступность и
 * названия проектов строго проверяются через `ProjectReader.refsFor(actor, ids)`
 * ДО обрезки по `limit` — скрытые/секретные проекты никогда не утекают (I8).
 */
export async function executeProjectTopMetric(
  prisma: PrismaService,
  projectReader: ProjectReader,
  metric: 'projects_top_tasks' | 'projects_top_hours',
  kind: 'chart' | 'leaderboard',
  limit: number,
  taskWhere: Prisma.TaskWhereInput,
  closedTimeWhere: Prisma.TimeEntryWhereInput,
  actor: AuthUser,
  generatedAt: string,
  openTimeWhere?: Prisma.TimeEntryWhereInput,
): Promise<WidgetQueryResult> {
  let pairs: { projectId: string; value: number }[];
  if (metric === 'projects_top_tasks') {
    const grouped = await prisma.task.groupBy({
      by: ['projectId'],
      where: { AND: [taskWhere, { projectId: { not: null } }] },
      _count: { _all: true },
    });
    pairs = grouped
      .filter((g): g is typeof g & { projectId: string } => g.projectId !== null)
      .map((g) => ({ projectId: g.projectId, value: g._count._all }));
  } else {
    const [grouped, liveRows] = await Promise.all([
      prisma.timeEntry.groupBy({
        by: ['projectId'],
        where: { ...closedTimeWhere, projectId: { not: null } },
        _sum: { minutes: true },
      }),
      loadOpenTimerRows(prisma, openTimeWhere),
    ]);
    const merged = mergeMinutesByProject(
      grouped
        .filter((g): g is typeof g & { projectId: string } => g.projectId !== null)
        .map((g) => ({ projectId: g.projectId, minutes: g._sum.minutes ?? 0 })),
      liveRows,
    );
    pairs = [...merged.entries()]
      .map(([projectId, mins]) => ({ projectId, value: Math.round(mins) }))
      .filter((p) => p.value > 0);
  }
  if (pairs.length === 0) return { status: 'empty', generatedAt, data: null };

  // Гидратация и строгая фильтрация по видимым актёру проектам ДО slice(0, limit).
  const refs = await projectReader.refsFor(
    actor,
    pairs.map((p) => p.projectId),
  );
  const refMap = new Map(refs.map((r) => [r.id, r]));
  const visible = pairs
    .filter((p) => refMap.has(p.projectId))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
  if (visible.length === 0) return { status: 'empty', generatedAt, data: null };

  const valueFormat = metric === 'projects_top_hours' ? ('duration_minutes' as const) : undefined;

  if (kind === 'leaderboard') {
    const rows: LeaderboardRow[] = visible.map((s) => ({
      id: s.projectId,
      label: refMap.get(s.projectId)!.name,
      value: s.value,
      ...(valueFormat ? { valueFormat } : {}),
      linkTo: `/projects?cards=project:${s.projectId}`,
    }));
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'leaderboard', ...(valueFormat ? { valueFormat } : {}), rows },
    };
  }
  const points: ChartPoint[] = visible.map((s) => ({
    key: s.projectId,
    label: refMap.get(s.projectId)!.name,
    value: s.value,
  }));
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      ...(valueFormat ? { valueFormat } : {}),
      points,
      total: points.reduce((a, b) => a + b.value, 0),
    },
  };
}
