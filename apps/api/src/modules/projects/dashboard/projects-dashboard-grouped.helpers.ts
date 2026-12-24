import type { ChartPoint, LeaderboardRow, WidgetQueryResult } from '@nodus/contracts';

import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';

/** Форматирует сгруппированную метрику проектов в `leaderboard` или `chart`. */
export function formatGroupedProjectsMetric(
  items: { id: string; label: string; value: number }[],
  kind: 'kpi' | 'chart' | 'leaderboard',
  limit: number,
  generatedAt: string,
): WidgetQueryResult {
  const sorted = items.sort((a, b) => b.value - a.value).slice(0, limit);
  if (kind === 'leaderboard') {
    const rows: LeaderboardRow[] = sorted.map((item) => ({
      id: item.id,
      label: item.label,
      value: item.value,
      linkTo: '/projects',
    }));
    return { status: 'ok', generatedAt, data: { kind: 'leaderboard', rows } };
  }
  const points: ChartPoint[] = sorted.map((item) => ({
    key: item.id,
    label: item.label,
    value: item.value,
  }));
  const total = sorted.reduce((acc, item) => acc + item.value, 0);
  return { status: 'ok', generatedAt, data: { kind: 'chart', points, total } };
}

/** Группировка проектов по типу проекта для виджетов дашборда. */
export async function groupProjectsByType(
  prisma: PrismaClient,
  baseWhere: Prisma.ProjectWhereInput,
  kind: 'kpi' | 'chart' | 'leaderboard',
  limit: number,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const grouped = await prisma.project.groupBy({
    by: ['typeId'],
    where: baseWhere,
    _count: { _all: true },
  });
  if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
  const typeIds = grouped.map((r) => r.typeId).filter((id): id is string => id !== null);
  const types =
    typeIds.length > 0
      ? await prisma.projectType.findMany({
          where: { id: { in: typeIds } },
          select: { id: true, name: true },
        })
      : [];
  const nameMap = new Map(types.map((t) => [t.id, t.name]));
  return formatGroupedProjectsMetric(
    grouped.map((r) => ({
      id: r.typeId ?? 'no-type',
      label: r.typeId ? (nameMap.get(r.typeId) ?? 'Тип проекта') : 'Без типа',
      value: r._count._all,
    })),
    kind,
    limit,
    generatedAt,
  );
}

/** Группировка проектов по папке-портфелю для виджетов дашборда. */
export async function groupProjectsByPortfolio(
  prisma: PrismaClient,
  baseWhere: Prisma.ProjectWhereInput,
  kind: 'kpi' | 'chart' | 'leaderboard',
  limit: number,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const grouped = await prisma.project.groupBy({
    by: ['portfolioId'],
    where: baseWhere,
    _count: { _all: true },
  });
  if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
  const ids = grouped.map((r) => r.portfolioId).filter((id): id is string => id !== null);
  const groups =
    ids.length > 0
      ? await prisma.projectGroup.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
  const nameMap = new Map(groups.map((g) => [g.id, g.name]));
  return formatGroupedProjectsMetric(
    grouped.map((r) => ({
      id: r.portfolioId ?? 'no-portfolio',
      label: r.portfolioId ? (nameMap.get(r.portfolioId) ?? 'Портфель') : 'Без портфеля',
      value: r._count._all,
    })),
    kind,
    limit,
    generatedAt,
  );
}
