import type { ChartPoint, WidgetQueryResult } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { weekBucketStart } from '../../../core/ports/dashboard-period.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';

/** Вычисляет понедельный тренд регистрации писем (`letters_trend`, лимит 10k строк). */
export async function computeLettersTrend(
  prisma: PrismaService,
  base: Prisma.LetterWhereInput,
  from: Date | null,
  to: Date,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const rows = await prisma.letter.findMany({
    where: { AND: [base, ...(from ? [{ registeredAt: { gte: from, lte: to } }] : [])] },
    select: { registeredAt: true },
    orderBy: { registeredAt: 'desc' },
    take: 10_000,
  });
  if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
  const buckets = new Map<string, { label: string; value: number }>();
  for (const row of rows) {
    if (!row.registeredAt) continue;
    const b = weekBucketStart(row.registeredAt);
    const existing = buckets.get(b.key);
    if (existing) existing.value += 1;
    else buckets.set(b.key, { label: b.label, value: 1 });
  }
  const points: ChartPoint[] = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => ({ key, label: item.label, value: item.value }));
  return { status: 'ok', generatedAt, data: { kind: 'chart', points, total: rows.length } };
}

/** График распределения писем по направлению (`letters_by_direction`). */
export async function computeLettersByDirection(
  prisma: PrismaService,
  base: Prisma.LetterWhereInput,
  from: Date | null,
  to: Date,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const grouped = await prisma.letter.groupBy({
    by: ['direction'],
    where: { AND: [base, ...(from ? [{ registeredAt: { gte: from, lte: to } }] : [])] },
    _count: { _all: true },
  });
  if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
  const points: ChartPoint[] = grouped.map((r) => ({
    key: r.direction,
    label: r.direction === 'incoming' ? 'Входящие' : 'Исходящие',
    value: r._count._all,
  }));
  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'chart', points, total: points.reduce((a, b) => a + b.value, 0) },
  };
}

/** График распределения писем по этапам маршрута (`letters_by_stage`, #1919). */
export async function computeLettersByStage(
  prisma: PrismaService,
  catalog: ProcessCatalogReader,
  base: Prisma.LetterWhereInput,
  from: Date | null,
  to: Date,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const grouped = await prisma.letter.groupBy({
    by: ['stageId'],
    where: { AND: [base, ...(from ? [{ registeredAt: { gte: from, lte: to } }] : [])] },
    _count: { _all: true },
  });
  if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
  const stages = await catalog.stagesByIds(grouped.map((g) => g.stageId));
  const nameById = new Map(stages.map((s) => [s.id, s.name]));
  const points: ChartPoint[] = grouped
    .map((row) => ({
      key: row.stageId,
      label: nameById.get(row.stageId) ?? 'Статус',
      value: row._count._all,
    }))
    .sort((a, b) => b.value - a.value);
  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'chart', points, total: points.reduce((a, b) => a + b.value, 0) },
  };
}
