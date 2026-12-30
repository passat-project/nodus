import type {
  BiBuilderQuery,
  DashboardCrossFilters,
  WidgetQueryResult,
  WidgetValueFormat,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import {
  allCurrenciesCrossJoinSql,
  currencyAggColumnSql,
  extractCurrencyIds,
  isMoneyAggregation,
  resolveBiCurrencySummary,
  type BiCurrencySummary,
} from './bi-query-currency.js';
import { BI_EMPTY_LABEL, buildDimSql, buildUnnestSql } from './bi-query-drilldown.js';
import { buildMultiSumDivisorSql, pickUnnestMultiField } from './bi-query-multi-split.js';
import { accumulateBiCellMap, isDurationAggregation, roundBi2 } from './bi-query-pivot.js';
import {
  buildMeasureSql,
  resolveBiField,
  type BiEntitySqlSpec,
  type ResolvedBiField,
} from './bi-query-sql.js';

const MAX_SERIES = 12;

/** Выполняет 2D-график (`chart` с `seriesBy`) с контролем валют денежных мер (#1466, #2040). */
export async function executeBiChart2d(
  tx: TransactionClient,
  bq: BiBuilderQuery,
  spec: BiEntitySqlSpec,
  whereSql: Prisma.Sql,
  grpField: ResolvedBiField,
  grpDim: { keyExpr: Prisma.Sql; labelExpr: Prisma.Sql },
  isDateBucket: boolean,
  limit: number,
  generatedAt: string,
  filters?: DashboardCrossFilters,
): Promise<WidgetQueryResult> {
  const serField = resolveBiField(bq.seriesBy!.field, spec);
  const serDim = buildDimSql(serField, bq.seriesBy!.dateBucket);
  const m0 = bq.measures[0] ?? { fn: 'count' as const };
  const lateralSql = buildUnnestSql([grpField, serField]);
  const sumDivisorSql = buildMultiSumDivisorSql(
    pickUnnestMultiField([grpField, serField]),
    filters,
    spec,
    bq,
  );
  const { sql: mSql, resolvedField } = buildMeasureSql(m0, spec, sumDivisorSql);
  const moneyAgg = isMoneyAggregation(m0.fn, resolvedField?.currencyExpr);
  const innerCurrSql = moneyAgg
    ? Prisma.sql`, ${currencyAggColumnSql(resolvedField!.currencyExpr!)}`
    : Prisma.empty;
  const grpDeferred = Boolean(grpField.labelForKeyExpr && !bq.groupBy?.dateBucket);
  const serDeferred = Boolean(serField.labelForKeyExpr && !bq.seriesBy?.dateBucket);
  const gLabelInner = grpDeferred
    ? Prisma.sql`NULL::text`
    : Prisma.sql`COALESCE(NULLIF(btrim((${grpDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL})`;
  const sKeyInner = serDeferred
    ? Prisma.sql`COALESCE(NULLIF(btrim((${serDim.keyExpr})::text), ''), '__empty__')`
    : Prisma.sql`COALESCE(NULLIF(btrim((${serDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL})`;
  const gLabelOuter = grpDeferred
    ? Prisma.sql`COALESCE(NULLIF(btrim((${grpField.labelForKeyExpr!(Prisma.sql`agg.g_key`)})::text), ''), ${BI_EMPTY_LABEL})`
    : Prisma.sql`agg.g_label`;
  const sLabelOuter = serDeferred
    ? Prisma.sql`COALESCE(NULLIF(btrim((${serField.labelForKeyExpr!(Prisma.sql`agg.s_key`)})::text), ''), ${BI_EMPTY_LABEL})`
    : Prisma.sql`agg.s_key`;
  type Chart2dRow = {
    g_key: string;
    g_label: string;
    s_label: string;
    val: number;
    cnt?: number;
    _currencies?: unknown;
    _all_currencies?: unknown;
  };
  // При денежной мере собираем валюты в CTE `grouped` до `LIMIT 600` (без второго скана, #2040).
  const rows = moneyAgg
    ? await tx.$queryRaw<Chart2dRow[]>`
        WITH grouped AS (
          SELECT
            COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
            ${gLabelInner} AS g_label,
            ${sKeyInner} AS s_key,
            ${mSql} AS val,
            COUNT(*)::int AS cnt${innerCurrSql}
          FROM ${spec.fromSql} ${lateralSql}
          WHERE ${whereSql}
          GROUP BY 1, 2, 3
        )
        SELECT agg.g_key, ${gLabelOuter} AS g_label, ${sLabelOuter} AS s_label, agg.val, agg.cnt, cur."_all_currencies"
        FROM (SELECT * FROM grouped ORDER BY 4 DESC LIMIT 600) agg
        ${allCurrenciesCrossJoinSql(['_currencies'])}
      `
    : grpDeferred || serDeferred
      ? await tx.$queryRaw<Chart2dRow[]>`
          SELECT agg.g_key, ${gLabelOuter} AS g_label, ${sLabelOuter} AS s_label, agg.val, agg.cnt
          FROM (
            SELECT
              COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
              ${gLabelInner} AS g_label,
              ${sKeyInner} AS s_key,
              ${mSql} AS val,
              COUNT(*)::int AS cnt
            FROM ${spec.fromSql} ${lateralSql}
            WHERE ${whereSql}
            GROUP BY 1, 2, 3
            ORDER BY 4 DESC
            LIMIT 600
          ) agg
        `
      : await tx.$queryRaw<Chart2dRow[]>`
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
  const currencySummary = moneyAgg
    ? await resolveBiCurrencySummary(tx, extractCurrencyIds(rows))
    : {};
  const valueFormat = isDurationAggregation(m0.fn, resolvedField)
    ? ('duration_minutes' as const)
    : undefined;
  const defaultUnit = m0.fn === 'share_pct' ? '%' : undefined;
  return buildBiChart2dResult(
    rows,
    m0.fn,
    bq.sortBy,
    isDateBucket,
    limit,
    MAX_SERIES,
    generatedAt,
    currencySummary,
    defaultUnit,
    valueFormat,
  );
}

/** Собирает 2D-результат графика (`chart` с `seriesBy`) из агрегированных строк SQL. */
export function buildBiChart2dResult(
  rows: readonly { g_key: string; g_label: string; s_label: string; val: number; cnt?: number }[],
  measureFn: BiBuilderQuery['measures'][number]['fn'],
  sortBy: BiBuilderQuery['sortBy'],
  isDateBucket: boolean,
  limit: number,
  maxSeries: number,
  generatedAt: string,
  currency?: BiCurrencySummary,
  defaultUnit?: string,
  valueFormat?: WidgetValueFormat,
): WidgetQueryResult {
  const isDuration = valueFormat === 'duration_minutes';
  const cellMap = accumulateBiCellMap(
    rows,
    (r) => `${r.g_label}\u0000${r.s_label}`,
    (r) => r.val,
    (r) => r.cnt ?? 1,
    measureFn,
    isDuration,
  );
  const catTotals = accumulateBiCellMap(
    rows,
    (r) => r.g_label,
    (r) => r.val,
    (r) => r.cnt ?? 1,
    measureFn,
    isDuration,
  );
  const catStats = new Map<string, { key: string; label: string; total: number }>();
  for (const r of rows) {
    if (!catStats.has(r.g_label)) {
      catStats.set(r.g_label, {
        key: r.g_key,
        label: r.g_label,
        total: catTotals.get(r.g_label) ?? 0,
      });
    }
  }
  const sortedCats = [...catStats.values()]
    .sort((a, b) => {
      if (sortBy === 'value_asc') return a.total - b.total;
      if (sortBy === 'label_asc') {
        return isDateBucket ? a.key.localeCompare(b.key) : a.label.localeCompare(b.label, 'ru');
      }
      if (sortBy === 'label_desc') {
        return isDateBucket ? b.key.localeCompare(a.key) : b.label.localeCompare(a.label, 'ru');
      }
      return b.total - a.total;
    })
    .slice(0, limit);
  const categories = sortedCats.map((c) => c.label);
  const seriesNames = [...new Set(rows.map((r) => r.s_label))].slice(0, maxSeries);
  const series = seriesNames.map((label) => ({
    key: label,
    label,
    values: categories.map((cat) => cellMap.get(`${cat}\u0000${label}`) ?? 0),
    ...(isDuration ? { valueFormat: 'duration_minutes' as const } : {}),
  }));
  const points = sortedCats.map((cat, idx) => ({
    key: cat.key,
    label: cat.label,
    // При смешении разных валют не складываем серии разных валют в общую сумму (#2040).
    value: currency?.warning
      ? 0
      : isDuration
        ? Math.round(series.reduce((sum, s) => sum + (s.values[idx] ?? 0), 0))
        : roundBi2(series.reduce((sum, s) => sum + (s.values[idx] ?? 0), 0)),
  }));
  const unit = currency?.warning ? undefined : (currency?.unit ?? defaultUnit);
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      ...(unit ? { unit } : {}),
      ...(!currency?.warning && valueFormat ? { valueFormat } : {}),
      ...(currency?.warning ? { warning: currency.warning } : {}),
      points,
      categories,
      series,
    },
  };
}
