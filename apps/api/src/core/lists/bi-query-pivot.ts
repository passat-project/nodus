import type { BiBuilderQuery, WidgetQueryResult } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { buildDimSql, buildMeasureSql } from './bi-query-filters.js';
import {
  BI_EMPTY_LABEL,
  buildUnnestSql,
  resolveBiField,
  roundBi2,
  type BiEntitySqlSpec,
} from './bi-query-sql.js';

const MAX_BUCKETS = 50;
const MAX_SERIES = 20;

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

  const rawRows = await tx.$queryRaw<{ r_label: string; c_label: string; val: number }[]>`
    SELECT ${outerRowExpr} AS r_label, ${outerColExpr} AS c_label, agg.val
    FROM (
      SELECT ${innerRowExpr} AS r_key, ${innerColExpr} AS c_key, ${mSql} AS val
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
  const lookup = new Map(rawRows.map((r) => [`${r.r_label}\u0000${r.c_label}`, roundBi2(r.val)]));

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
