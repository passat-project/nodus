import type { BiBuilderQuery, DashboardCrossFilters, WidgetQueryResult } from '@nodus/contracts';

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
import { buildMultiSumDivisorSql, pickUnnestMultiField } from './bi-query-multi-split.js';
import { BI_EMPTY_LABEL, buildDimSql, buildUnnestSql, roundBi2 } from './bi-query-drilldown.js';
import { buildMeasureSql, resolveBiField, type BiEntitySqlSpec } from './bi-query-sql.js';

const MAX_BUCKETS = 50;
const MAX_SERIES = 20;

interface CellAccumulator {
  val: number;
  weight: number;
}

/**
 * Аккумулирует ячейки `(keyA, keyB) -> value` с учётом коллизий одинаковых подписей
 * (например, два удалённых проекта или тёзки) по функции меры `fn` (#1616).
 */
export function accumulateBiCellMap<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  valOf: (row: T) => number,
  cntOf: (row: T) => number,
  fn: BiBuilderQuery['measures'][number]['fn'],
): Map<string, number> {
  const isWeightedAvg = fn === 'avg' || fn === 'share_pct';
  const acc = new Map<string, CellAccumulator>();
  for (const row of rows) {
    const k = keyOf(row);
    const v = Number(valOf(row) || 0);
    const w = Math.max(1, Number(cntOf(row) || 1));
    const prev = acc.get(k);
    if (!prev) {
      acc.set(k, { val: isWeightedAvg ? v * w : v, weight: w });
      continue;
    }
    if (fn === 'min') {
      prev.val = Math.min(prev.val, v);
    } else if (fn === 'max') {
      prev.val = Math.max(prev.val, v);
    } else if (isWeightedAvg) {
      prev.val += v * w;
      prev.weight += w;
    } else {
      prev.val += v;
    }
  }
  const result = new Map<string, number>();
  for (const [k, item] of acc) {
    result.set(k, roundBi2(isWeightedAvg ? item.val / item.weight : item.val));
  }
  return result;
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
): WidgetQueryResult {
  const cellMap = accumulateBiCellMap(
    rows,
    (r) => `${r.g_label}\u0000${r.s_label}`,
    (r) => r.val,
    (r) => r.cnt ?? 1,
    measureFn,
  );
  const catTotals = accumulateBiCellMap(
    rows,
    (r) => r.g_label,
    (r) => r.val,
    (r) => r.cnt ?? 1,
    measureFn,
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
  }));
  const points = sortedCats.map((cat, idx) => ({
    key: cat.key,
    label: cat.label,
    // При смешении разных валют не складываем серии разных валют в общую сумму (#2040).
    value: currency?.warning
      ? 0
      : roundBi2(series.reduce((sum, s) => sum + (s.values[idx] ?? 0), 0)),
  }));
  const unit = currency?.warning ? undefined : (currency?.unit ?? defaultUnit);
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      ...(unit ? { unit } : {}),
      ...(currency?.warning ? { warning: currency.warning } : {}),
      points,
      categories,
      series,
    },
  };
}

/** Выполняет KPI-запрос BI-конструктора (с контролем смешения валют и делением `SUM` по множественным фильтрам). */
export async function executeBiKpi(
  tx: TransactionClient,
  bq: BiBuilderQuery,
  spec: BiEntitySqlSpec,
  whereSql: Prisma.Sql,
  generatedAt: string,
  filters?: DashboardCrossFilters,
): Promise<WidgetQueryResult> {
  const m0 = bq.measures[0] ?? { fn: 'count' as const };
  const sumDivisorSql = buildMultiSumDivisorSql(undefined, filters, spec, bq);
  const { sql: mSql, resolvedField } = buildMeasureSql(m0, spec, sumDivisorSql);
  const moneyAgg = isMoneyAggregation(m0.fn, resolvedField?.currencyExpr);
  const currencyCheck = moneyAgg
    ? Prisma.sql`COUNT(DISTINCT ${resolvedField!.currencyExpr!})::int`
    : Prisma.sql`0::int`;
  const singleCurrencySql = moneyAgg
    ? Prisma.sql`MIN(${resolvedField!.currencyExpr!})::text`
    : Prisma.sql`NULL::text`;
  const rows = await tx.$queryRaw<
    { val: number | null; currencies: number; single_curr?: string | null }[]
  >`
    SELECT ${mSql} AS val, ${currencyCheck} AS currencies, ${singleCurrencySql} AS single_curr
    FROM ${spec.fromSql}
    WHERE ${whereSql}
  `;
  const row = rows[0];
  const value = roundBi2(Number(row?.val ?? 0));
  const mixedCurrencies = (row?.currencies ?? 0) > 1;
  const currencySummary: BiCurrencySummary = mixedCurrencies
    ? { warning: 'mixed_currencies' }
    : row?.currencies === 1 && row.single_curr
      ? await resolveBiCurrencySummary(tx, [row.single_curr])
      : {};
  const defaultUnit = resolvedField?.scaleDivisor === 60 ? 'ч' : undefined;
  const unit = currencySummary.warning ? undefined : (currencySummary.unit ?? defaultUnit);
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value,
      ...(unit ? { unit } : {}),
      previousValue: null,
      deltaPercent: null,
      hint: mixedCurrencies ? 'Обнаружены разные валюты' : undefined,
      ...(currencySummary.warning ? { warning: currencySummary.warning } : {}),
    },
  };
}

/**
 * Выполняет сводную таблицу (Pivot) BI-конструктора (#1466, #1616).
 * Для ссылочных `cf.*` с `labelForKeyExpr` группирует во внутреннем подзапросе строго по ключу,
 * резолвя человекочитаемые подписи только на итоговых `LIMIT 600` строках (без SubPlan на каждую строку).
 */
export async function executeBiPivot(
  tx: TransactionClient,
  bq: BiBuilderQuery,
  spec: BiEntitySqlSpec,
  whereSql: Prisma.Sql,
  generatedAt: string,
  filters?: DashboardCrossFilters,
): Promise<WidgetQueryResult> {
  if (!bq.groupBy) return { status: 'empty', generatedAt, data: null };
  const rowField = resolveBiField(bq.groupBy.field, spec);
  const rowDim = buildDimSql(rowField, bq.groupBy.dateBucket);
  const colField = bq.seriesBy ? resolveBiField(bq.seriesBy.field, spec) : null;
  const colDim = colField ? buildDimSql(colField, bq.seriesBy?.dateBucket) : null;
  const m0 = bq.measures[0] ?? { fn: 'count' as const };
  const lateralSql = buildUnnestSql([rowField, ...(colField ? [colField] : [])]);
  const sumDivisorSql = buildMultiSumDivisorSql(
    pickUnnestMultiField([rowField, colField]),
    filters,
    spec,
    bq,
  );
  const { sql: mSql, resolvedField } = buildMeasureSql(m0, spec, sumDivisorSql);
  const moneyAgg = isMoneyAggregation(m0.fn, resolvedField?.currencyExpr);
  const innerCurrSql = moneyAgg
    ? Prisma.sql`, ${currencyAggColumnSql(resolvedField!.currencyExpr!)}`
    : Prisma.empty;
  const rowDeferred = Boolean(rowField.labelForKeyExpr && !bq.groupBy.dateBucket);
  const colDeferred = Boolean(colField?.labelForKeyExpr && !bq.seriesBy?.dateBucket);
  const innerRowExpr = rowDeferred
    ? Prisma.sql`COALESCE(NULLIF(btrim((${rowDim.keyExpr})::text), ''), '__empty__')`
    : Prisma.sql`COALESCE(NULLIF(btrim((${rowDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL})`;
  const innerColExpr = colDim
    ? colDeferred
      ? Prisma.sql`COALESCE(NULLIF(btrim((${colDim.keyExpr})::text), ''), '__empty__')`
      : Prisma.sql`COALESCE(NULLIF(btrim((${colDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL})`
    : Prisma.sql`'Итого'`;
  const outerRowExpr = rowDeferred
    ? Prisma.sql`COALESCE(NULLIF(btrim((${rowField.labelForKeyExpr!(Prisma.sql`agg.r_key`)})::text), ''), ${BI_EMPTY_LABEL})`
    : Prisma.sql`agg.r_key`;
  const outerColExpr = colDeferred
    ? Prisma.sql`COALESCE(NULLIF(btrim((${colField!.labelForKeyExpr!(Prisma.sql`agg.c_key`)})::text), ''), ${BI_EMPTY_LABEL})`
    : Prisma.sql`agg.c_key`;

  type PivotRawRow = {
    r_label: string;
    c_label: string;
    val: number;
    cnt?: number;
    _currencies?: unknown;
    _all_currencies?: unknown;
  };
  // При денежной мере собираем валюты в CTE `grouped` до `LIMIT 600` (без второго скана, #2040).
  const rawRows = moneyAgg
    ? await tx.$queryRaw<PivotRawRow[]>`
        WITH grouped AS (
          SELECT ${innerRowExpr} AS r_key, ${innerColExpr} AS c_key, ${mSql} AS val, COUNT(*)::int AS cnt${innerCurrSql}
          FROM ${spec.fromSql} ${lateralSql}
          WHERE ${whereSql}
          GROUP BY 1, 2
        )
        SELECT ${outerRowExpr} AS r_label, ${outerColExpr} AS c_label, agg.val, agg.cnt, cur."_all_currencies"
        FROM (SELECT * FROM grouped ORDER BY 3 DESC LIMIT 600) agg
        ${allCurrenciesCrossJoinSql(['_currencies'])}
      `
    : await tx.$queryRaw<PivotRawRow[]>`
        SELECT ${outerRowExpr} AS r_label, ${outerColExpr} AS c_label, agg.val, agg.cnt
        FROM (
          SELECT ${innerRowExpr} AS r_key, ${innerColExpr} AS c_key, ${mSql} AS val, COUNT(*)::int AS cnt
          FROM ${spec.fromSql} ${lateralSql}
          WHERE ${whereSql}
          GROUP BY 1, 2
          ORDER BY 3 DESC
          LIMIT 600
        ) agg
      `;

  if (rawRows.length === 0) return { status: 'empty', generatedAt, data: null };

  const currencySummary = moneyAgg
    ? await resolveBiCurrencySummary(tx, extractCurrencyIds(rawRows))
    : {};
  const mixed = currencySummary.warning === 'mixed_currencies';
  const defaultUnit = resolvedField?.scaleDivisor === 60 ? 'ч' : undefined;
  const unit = mixed ? undefined : (currencySummary.unit ?? defaultUnit);

  const rowOrder = [...new Set(rawRows.map((r) => r.r_label))].slice(0, MAX_BUCKETS);
  const colOrder = [...new Set(rawRows.map((r) => r.c_label))].slice(0, MAX_SERIES);
  const lookup = accumulateBiCellMap(
    rawRows,
    (r) => `${r.r_label}\u0000${r.c_label}`,
    (r) => r.val,
    (r) => r.cnt ?? 1,
    m0.fn,
  );

  const values: (number | null)[][] = rowOrder.map((r) =>
    colOrder.map((c) => lookup.get(`${r}\u0000${c}`) ?? 0),
  );
  // При разных валютах не складываем разные валюты в общие итоги (`rowTotals`/`colTotals`/`grandTotal`, #2040).
  const rowTotals = mixed
    ? rowOrder.map(() => 0)
    : values.map((row) => roundBi2(row.reduce<number>((a, b) => a + (b ?? 0), 0)));
  const colTotals = mixed
    ? colOrder.map(() => 0)
    : colOrder.map((_, cIdx) =>
        roundBi2(values.reduce<number>((a, row) => a + (row[cIdx] ?? 0), 0)),
      );
  const grandTotal = mixed ? 0 : roundBi2(rowTotals.reduce<number>((a, b) => a + b, 0));

  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'pivot',
      ...(unit ? { unit } : {}),
      ...(currencySummary.warning ? { warning: currencySummary.warning } : {}),
      rowLabels: rowOrder,
      colLabels: colOrder,
      cells: values,
      rowTotals,
      colTotals,
      grandTotal,
    },
  };
}
