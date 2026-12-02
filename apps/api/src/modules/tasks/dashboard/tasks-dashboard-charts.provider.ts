import type { AuthUser, ChartPoint, LeaderboardRow, WidgetQueryResult } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { weekBucketStart, type resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { minutesToHours } from './tasks-dashboard-labor.js';

const PRIORITY_LABELS: Record<string, string> = {
  low: 'Низкий',
  medium: 'Обычный',
  high: 'Высокий',
  urgent: 'Срочный',
};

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
        label: PRIORITY_LABELS[g.priority] ?? g.priority,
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
      orderBy: { completedAt: 'asc' },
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
 * на стороне `tasks` поверх уже отфильтрованного `where`, а названия проектов
 * гидратируются через кросс-модульный порт `ProjectReader.refsFor` (I3/I8).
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
    const grouped = await prisma.timeEntry.groupBy({
      by: ['projectId'],
      where: { ...closedTimeWhere, projectId: { not: null } },
      _sum: { minutes: true },
    });
    pairs = grouped
      .filter((g): g is typeof g & { projectId: string } => g.projectId !== null)
      .map((g) => ({ projectId: g.projectId, value: minutesToHours(g._sum.minutes ?? 0) }))
      .filter((p) => p.value > 0);
  }
  const sorted = pairs.sort((a, b) => b.value - a.value).slice(0, limit);
  if (sorted.length === 0) return { status: 'empty', generatedAt, data: null };

  const refs = await projectReader.refsFor(
    actor,
    sorted.map((s) => s.projectId),
  );
  const refMap = new Map(refs.map((r) => [r.id, r]));
  const unit = metric === 'projects_top_hours' ? 'ч' : undefined;

  if (kind === 'leaderboard') {
    const rows: LeaderboardRow[] = sorted.map((s) => ({
      id: s.projectId,
      label: refMap.get(s.projectId)?.name ?? 'Проект',
      value: s.value,
      unit,
      linkTo: `/projects?project=${s.projectId}`,
    }));
    return { status: 'ok', generatedAt, data: { kind: 'leaderboard', unit, rows } };
  }
  const points: ChartPoint[] = sorted.map((s) => ({
    key: s.projectId,
    label: refMap.get(s.projectId)?.name ?? 'Проект',
    value: s.value,
  }));
  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'chart', unit, points, total: points.reduce((a, b) => a + b.value, 0) },
  };
}
