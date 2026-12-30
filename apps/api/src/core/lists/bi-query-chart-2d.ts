import type { BiBuilderQuery, DashboardCrossFilters, WidgetQueryResult } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import {
  allCurrenciesCrossJoinSql,
  currencyAggColumnSql,
  extractCurrencyIds,
  isMoneyAggregation,
  resolveBiCurrencySummary,
} from './bi-query-currency.js';
import { BI_EMPTY_LABEL, buildDimSql, buildUnnestSql } from './bi-query-drilldown.js';
import { buildMultiSumDivisorSql, pickUnnestMultiField } from './bi-query-multi-split.js';
import { buildBiChart2dResult } from './bi-query-pivot.js';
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
  const defaultUnit = resolvedField?.scaleDivisor === 60 ? 'ч' : undefined;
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
  );
}
