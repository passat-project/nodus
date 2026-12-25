import type {
  BiBuilderQuery,
  DashboardCrossFilters,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import type { PeriodBounds } from '../ports/dashboard-period.js';
import {
  buildBiCrossFilterClausesSql,
  buildBiPeriodClauseSql,
} from './bi-query-context-filters.js';
import { buildMultiSumDivisorSql, pickUnnestMultiField } from './bi-query-multi-split.js';
import { buildBiChart2dResult, executeBiKpi, executeBiPivot } from './bi-query-pivot.js';
import {
  BI_EMPTY_LABEL,
  buildDimSql,
  buildUnnestSql,
  executeBiTable,
  joinWhereSql,
  roundBi2,
} from './bi-query-drilldown.js';
import {
  buildBiFilterClausesSql,
  buildMeasureSql,
  resolveBiField,
  runWithBiTimeout,
  type BiEntitySqlSpec,
} from './bi-query-sql.js';

export { executeBiDrilldown, joinWhereSql } from './bi-query-drilldown.js';

const MAX_BUCKETS = 50;
const MAX_SERIES = 12;

/**
 * Универсальный исполнитель No-Code BI-конструктора (KPI, Chart 1D/2D/multi-measure,
 * Leaderboard, Pivot, Table) поверх `BiEntitySqlSpec` и обязательного `rbacWhere` (#1466).
 */
export async function executeBiBuilderQuery(
  prisma: PrismaService,
  query: WidgetQueryBody,
  spec: BiEntitySqlSpec,
  rbacWhere: readonly Prisma.Sql[],
  periodBounds: PeriodBounds | null,
): Promise<WidgetQueryResult> {
  const bq: BiBuilderQuery | undefined =
    query.kind === 'pivot' || query.kind === 'table'
      ? query.builderQuery
      : 'builderQuery' in query
        ? query.builderQuery
        : undefined;
  const generatedAt = new Date().toISOString();
  if (!bq) {
    return { status: 'empty', generatedAt, data: null };
  }

  const filters = 'filters' in query ? query.filters : undefined;
  const baseClauses: Prisma.Sql[] = [
    ...rbacWhere,
    ...buildBiFilterClausesSql(bq.where, spec),
    ...buildBiCrossFilterClausesSql(filters, spec, bq),
  ];
  const periodClause = buildBiPeriodClauseSql(periodBounds, bq, spec);
  if (periodClause) baseClauses.push(periodClause);
  const whereSql = joinWhereSql(baseClauses);

  return runWithBiTimeout(prisma, async (tx) => {
    if (query.kind === 'table') {
      return executeBiTable(tx, bq, spec, whereSql, query.limit ?? bq.limit ?? 25, generatedAt);
    }
    if (query.kind === 'kpi') {
      return executeBiKpi(tx, bq, spec, whereSql, generatedAt, filters);
    }
    if (query.kind === 'pivot') {
      return executeBiPivot(tx, bq, spec, whereSql, generatedAt, filters);
    }
    if (query.kind === 'chart' || query.kind === 'leaderboard') {
      return executeBiChartOrLeaderboard(tx, query.kind, bq, spec, whereSql, generatedAt, filters);
    }
    return { status: 'empty', generatedAt, data: null };
  });
}

async function executeBiChartOrLeaderboard(
  tx: TransactionClient,
  kind: 'chart' | 'leaderboard',
  bq: BiBuilderQuery,
  spec: BiEntitySqlSpec,
  whereSql: Prisma.Sql,
  generatedAt: string,
  filters?: DashboardCrossFilters,
): Promise<WidgetQueryResult> {
  if (!bq.groupBy) return { status: 'empty', generatedAt, data: null };
  const limit = Math.max(1, Math.min(MAX_BUCKETS, bq.limit ?? 15));
  const grpField = resolveBiField(bq.groupBy.field, spec);
  const grpDim = buildDimSql(grpField, bq.groupBy.dateBucket);
  // Для временных бакетов `label_asc`/`label_desc` сортирует по `g_key` (`YYYY-MM-DD`), сохраняя хронологию.
  const isDateBucket = grpField.type === 'date' && Boolean(bq.groupBy.dateBucket);
  const labelColIdx = isDateBucket ? Prisma.raw('1') : Prisma.raw('2');
  const orderSql =
    bq.sortBy === 'value_asc'
      ? Prisma.sql`3 ASC`
      : bq.sortBy === 'label_asc'
        ? Prisma.sql`${labelColIdx} ASC`
        : bq.sortBy === 'label_desc'
          ? Prisma.sql`${labelColIdx} DESC`
          : Prisma.sql`3 DESC`;

  if (kind === 'chart' && bq.seriesBy) {
    const serField = resolveBiField(bq.seriesBy.field, spec);
    const serDim = buildDimSql(serField, bq.seriesBy.dateBucket);
    const m0 = bq.measures[0] ?? { fn: 'count' as const };
    const lateralSql = buildUnnestSql([grpField, serField]);
    const sumDivisorSql = buildMultiSumDivisorSql(
      pickUnnestMultiField([grpField, serField]),
      filters,
      spec,
      bq,
    );
    const { sql: mSql } = buildMeasureSql(m0, spec, sumDivisorSql);
    const grpDeferred = Boolean(grpField.labelForKeyExpr && !bq.groupBy.dateBucket);
    const serDeferred = Boolean(serField.labelForKeyExpr && !bq.seriesBy.dateBucket);
    const rows =
      grpDeferred || serDeferred
        ? await tx.$queryRaw<
            { g_key: string; g_label: string; s_label: string; val: number; cnt?: number }[]
          >`
            SELECT
              agg.g_key,
              ${
                grpDeferred
                  ? Prisma.sql`COALESCE(NULLIF(btrim((${grpField.labelForKeyExpr!(Prisma.sql`agg.g_key`)})::text), ''), ${BI_EMPTY_LABEL})`
                  : Prisma.sql`agg.g_label`
              } AS g_label,
              ${
                serDeferred
                  ? Prisma.sql`COALESCE(NULLIF(btrim((${serField.labelForKeyExpr!(Prisma.sql`agg.s_key`)})::text), ''), ${BI_EMPTY_LABEL})`
                  : Prisma.sql`agg.s_key`
              } AS s_label,
              agg.val,
              agg.cnt
            FROM (
              SELECT
                COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
                ${
                  grpDeferred
                    ? Prisma.sql`NULL::text`
                    : Prisma.sql`COALESCE(NULLIF(btrim((${grpDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL})`
                } AS g_label,
                ${
                  serDeferred
                    ? Prisma.sql`COALESCE(NULLIF(btrim((${serDim.keyExpr})::text), ''), '__empty__')`
                    : Prisma.sql`COALESCE(NULLIF(btrim((${serDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL})`
                } AS s_key,
                ${mSql} AS val,
                COUNT(*)::int AS cnt
              FROM ${spec.fromSql} ${lateralSql}
              WHERE ${whereSql}
              GROUP BY 1, 2, 3
              ORDER BY 4 DESC
              LIMIT 600
            ) agg
          `
        : await tx.$queryRaw<
            { g_key: string; g_label: string; s_label: string; val: number; cnt?: number }[]
          >`
            SELECT
              COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
              COALESCE(NULLIF(btrim((${grpDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL}) AS g_label,
              COALESCE(NULLIF(btrim((${serDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL}) AS s_label,
              ${mSql} AS val,
              COUNT(*)::int AS cnt
            FROM ${spec.fromSql} ${lateralSql}
            WHERE ${whereSql}
            GROUP BY 1, 2, 3
            ORDER BY 4 DESC
            LIMIT 600
          `;
    if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
    return buildBiChart2dResult(
      rows,
      m0.fn,
      bq.sortBy,
      isDateBucket,
      limit,
      MAX_SERIES,
      generatedAt,
    );
  }

  const measures = bq.measures.slice(0, 4);
  const lateralSql = buildUnnestSql([grpField]);
  const sumDivisorSql = buildMultiSumDivisorSql(
    pickUnnestMultiField([grpField]),
    filters,
    spec,
    bq,
  );
  const builtMeasures = measures.map((m, idx) => {
    const built = buildMeasureSql(m, spec, sumDivisorSql);
    return {
      alias: `m_${idx}`,
      label: m.label ?? built.resolvedField?.label ?? 'Количество',
      sql: built.sql,
      unit: built.resolvedField?.scaleDivisor === 60 ? 'ч' : undefined,
    };
  });
  const primaryUnit = builtMeasures[0]?.unit;
  const selectMeasures = builtMeasures.map(
    (m) => Prisma.sql`${m.sql} AS ${Prisma.raw(`"${m.alias}"`)}`,
  );
  const deferLabel = Boolean(grpField.labelForKeyExpr && !bq.groupBy.dateBucket);
  const measureAliases = builtMeasures.map((m) => Prisma.raw(`agg."${m.alias}"`));
  const rows = deferLabel
    ? await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT
          agg.g_key,
          COALESCE(NULLIF(btrim((${grpField.labelForKeyExpr!(Prisma.sql`agg.g_key`)})::text), ''), ${BI_EMPTY_LABEL}) AS g_label,
          ${Prisma.join(measureAliases, ', ')}
        FROM (
          SELECT
            COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
            ${Prisma.join(selectMeasures, ', ')}
          FROM ${spec.fromSql} ${lateralSql}
          WHERE ${whereSql}
          GROUP BY 1
        ) agg
        ORDER BY ${orderSql}
        LIMIT ${limit}
      `
    : await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT
          COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
          COALESCE(NULLIF(btrim((${grpDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL}) AS g_label,
          ${Prisma.join(selectMeasures, ', ')}
        FROM ${spec.fromSql} ${lateralSql}
        WHERE ${whereSql}
        GROUP BY 1, 2
        ORDER BY ${orderSql}
        LIMIT ${limit}
      `;

  if (rows.length === 0) return { status: 'empty', generatedAt, data: null };

  if (kind === 'leaderboard') {
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'leaderboard',
        ...(primaryUnit ? { unit: primaryUnit } : {}),
        rows: rows.map((r) => ({
          id: String(r.g_key ?? ''),
          label: String(r.g_label ?? BI_EMPTY_LABEL),
          value: roundBi2(Number(r.m_0 ?? 0)),
          ...(primaryUnit ? { unit: primaryUnit } : {}),
        })),
      },
    };
  }

  const points = rows.map((r) => ({
    key: String(r.g_key ?? ''),
    label: String(r.g_label ?? BI_EMPTY_LABEL),
    value: roundBi2(Number(r.m_0 ?? 0)),
  }));

  if (builtMeasures.length > 1) {
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'chart',
        ...(primaryUnit ? { unit: primaryUnit } : {}),
        points,
        categories: points.map((p) => p.label),
        series: builtMeasures.map((m) => ({
          key: m.alias,
          label: m.label,
          values: rows.map((r) => roundBi2(Number(r[m.alias] ?? 0))),
        })),
      },
    };
  }

  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'chart', ...(primaryUnit ? { unit: primaryUnit } : {}), points },
  };
}
