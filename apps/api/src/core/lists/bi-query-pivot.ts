import type { BiBuilderQuery, WidgetQueryResult } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../database/transaction-runner.js';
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

/** Выполняет KPI-запрос BI-конструктора (с контролем смешения валют). */
export async function executeBiKpi(
  tx: TransactionClient,
  bq: BiBuilderQuery,
  spec: BiEntitySqlSpec,
  whereSql: Prisma.Sql,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const m0 = bq.measures[0] ?? { fn: 'count' as const };
  const { sql: mSql, resolvedField } = buildMeasureSql(m0, spec);
  const currencyCheck = resolvedField?.currencyExpr
    ? Prisma.sql`COUNT(DISTINCT ${resolvedField.currencyExpr})::int`
    : Prisma.sql`0::int`;
  const rows = await tx.$queryRaw<{ val: number | null; currencies: number }[]>`
    SELECT ${mSql} AS val, ${currencyCheck} AS currencies
    FROM ${spec.fromSql}
    WHERE ${whereSql}
  `;
  const row = rows[0];
  const value = roundBi2(Number(row?.val ?? 0));
  const mixedCurrencies = (row?.currencies ?? 0) > 1;
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value,
      previousValue: null,
      deltaPercent: null,
      hint: mixedCurrencies ? 'Обнаружены разные валюты' : undefined,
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
): Promise<WidgetQueryResult> {
  if (!bq.groupBy) return { status: 'empty', generatedAt, data: null };
  const rowField = resolveBiField(bq.groupBy.field, spec);
  const rowDim = buildDimSql(rowField, bq.groupBy.dateBucket);
  const colField = bq.seriesBy ? resolveBiField(bq.seriesBy.field, spec) : null;
  const colDim = colField ? buildDimSql(colField, bq.seriesBy?.dateBucket) : null;
  const m0 = bq.measures[0] ?? { fn: 'count' as const };
  const { sql: mSql } = buildMeasureSql(m0, spec);

  const lateralSql = buildUnnestSql([rowField, ...(colField ? [colField] : [])]);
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

  const rawRows = await tx.$queryRaw<
    { r_label: string; c_label: string; val: number; cnt?: number }[]
  >`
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
  const rowTotals = values.map((row) => roundBi2(row.reduce<number>((a, b) => a + (b ?? 0), 0)));
  const colTotals = colOrder.map((_, cIdx) =>
    roundBi2(values.reduce<number>((a, row) => a + (row[cIdx] ?? 0), 0)),
  );
  const grandTotal = roundBi2(rowTotals.reduce<number>((a, b) => a + b, 0));

  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'pivot',
      rowLabels: rowOrder,
      colLabels: colOrder,
      cells: values,
      rowTotals,
      colTotals,
      grandTotal,
    },
  };
}
