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
import { executeBiChart2d } from './bi-query-chart-2d.js';
import {
  buildBiCrossFilterClausesSql,
  buildBiPeriodClauseSql,
} from './bi-query-context-filters.js';
import {
  allCurrenciesCrossJoinSql,
  currencyAggColumnSql,
  extractCurrencyIds,
  isMoneyAggregation,
  resolveBiCurrencySummary,
} from './bi-query-currency.js';
import { buildMultiSumDivisorSql, pickUnnestMultiField } from './bi-query-multi-split.js';
import { executeBiKpi, executeBiPivot, isDurationAggregation, roundBi2 } from './bi-query-pivot.js';
import {
  BI_EMPTY_LABEL,
  buildDimSql,
  buildUnnestSql,
  executeBiTable,
  joinWhereSql,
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
    return executeBiChart2d(
      tx,
      bq,
      spec,
      whereSql,
      grpField,
      grpDim,
      isDateBucket,
      limit,
      generatedAt,
      filters,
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
    const isDuration = isDurationAggregation(m.fn, built.resolvedField);
    return {
      alias: `m_${idx}`,
      label: m.label ?? built.resolvedField?.label ?? 'Количество',
      sql: built.sql,
      isDuration,
      unit: m.fn === 'share_pct' ? '%' : undefined,
      currencyExpr: isMoneyAggregation(m.fn, built.resolvedField?.currencyExpr)
        ? built.resolvedField!.currencyExpr!
        : undefined,
    };
  });
  const moneyMeasures = builtMeasures.filter((m) => Boolean(m.currencyExpr));
  const currencyAliasesList = moneyMeasures.map((_, idx) => `_currencies_${idx}`);
  const currencyCols = moneyMeasures.map((m, idx) =>
    currencyAggColumnSql(m.currencyExpr!, currencyAliasesList[idx]),
  );
  const selectMeasures = [
    ...builtMeasures.map((m) => Prisma.sql`${m.sql} AS ${Prisma.raw(`"${m.alias}"`)}`),
    ...currencyCols,
  ];
  const deferLabel = Boolean(grpField.labelForKeyExpr && !bq.groupBy.dateBucket);
  const measureAliases = builtMeasures.map((m) => Prisma.raw(`agg."${m.alias}"`));
  const hasMoney = moneyMeasures.length > 0;
  const allCurrJoin = hasMoney ? allCurrenciesCrossJoinSql(currencyAliasesList) : Prisma.empty;
  const allCurrCol = hasMoney ? Prisma.sql`, cur."_all_currencies"` : Prisma.empty;
  // При наличии денежных мер выносим `GROUP BY` в CTE `grouped`, чтобы собрать валюты
  // по ВСЕМ группам до `ORDER BY ... LIMIT` без второго скана базовой таблицы (#2040).
  const rows = hasMoney
    ? deferLabel
      ? await tx.$queryRaw<Record<string, unknown>[]>`
          WITH grouped AS (
            SELECT
              COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
              ${Prisma.join(selectMeasures, ', ')}
            FROM ${spec.fromSql} ${lateralSql}
            WHERE ${whereSql}
            GROUP BY 1
          )
          SELECT
            agg.g_key,
            COALESCE(NULLIF(btrim((${grpField.labelForKeyExpr!(Prisma.sql`agg.g_key`)})::text), ''), ${BI_EMPTY_LABEL}) AS g_label,
            ${Prisma.join(measureAliases, ', ')}${allCurrCol}
          FROM grouped agg
          ${allCurrJoin}
          ORDER BY ${orderSql}
          LIMIT ${limit}
        `
      : await tx.$queryRaw<Record<string, unknown>[]>`
          WITH grouped AS (
            SELECT
              COALESCE(NULLIF(btrim((${grpDim.keyExpr})::text), ''), '__empty__') AS g_key,
              COALESCE(NULLIF(btrim((${grpDim.labelExpr})::text), ''), ${BI_EMPTY_LABEL}) AS g_label,
              ${Prisma.join(selectMeasures, ', ')}
            FROM ${spec.fromSql} ${lateralSql}
            WHERE ${whereSql}
            GROUP BY 1, 2
          )
          SELECT
            agg.g_key,
            agg.g_label,
            ${Prisma.join(measureAliases, ', ')}${allCurrCol}
          FROM grouped agg
          ${allCurrJoin}
          ORDER BY ${orderSql}
          LIMIT ${limit}
        `
    : deferLabel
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

  const currencySummary = hasMoney
    ? await resolveBiCurrencySummary(tx, extractCurrencyIds(rows))
    : {};
  // Единицу валюты ставим в `primaryUnit`, только если все меры денежные и однородны,
  // чтобы вторая денежная мера не перезаписывала единицу первой (`COUNT`/`%`, #2040).
  const firstIsMoney = Boolean(builtMeasures[0]?.currencyExpr);
  const allMoney = firstIsMoney && builtMeasures.every((m) => Boolean(m.currencyExpr));
  const firstIsDuration = Boolean(builtMeasures[0]?.isDuration);
  const allDuration = firstIsDuration && builtMeasures.every((m) => m.isDuration);
  const primaryUnit = currencySummary.warning
    ? undefined
    : allMoney
      ? currencySummary.unit
      : firstIsMoney
        ? undefined
        : builtMeasures[0]?.unit;
  const primaryValueFormat =
    !currencySummary.warning && (kind === 'leaderboard' ? firstIsDuration : allDuration)
      ? ('duration_minutes' as const)
      : undefined;
  const commonMeta = {
    ...(primaryUnit ? { unit: primaryUnit } : {}),
    ...(primaryValueFormat ? { valueFormat: primaryValueFormat } : {}),
    ...(currencySummary.warning ? { warning: currencySummary.warning } : {}),
  };
  const roundVal = (raw: unknown, isDur: boolean) =>
    isDur ? Math.round(Number(raw ?? 0)) : roundBi2(Number(raw ?? 0));

  if (kind === 'leaderboard') {
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'leaderboard',
        ...commonMeta,
        rows: rows.map((r) => ({
          id: String(r.g_key ?? ''),
          label: String(r.g_label ?? BI_EMPTY_LABEL),
          value: roundVal(r.m_0, firstIsDuration),
          ...(primaryUnit ? { unit: primaryUnit } : {}),
          ...(primaryValueFormat ? { valueFormat: primaryValueFormat } : {}),
        })),
      },
    };
  }

  const points = rows.map((r) => ({
    key: String(r.g_key ?? ''),
    label: String(r.g_label ?? BI_EMPTY_LABEL),
    value: roundVal(r.m_0, firstIsDuration),
  }));

  if (builtMeasures.length > 1) {
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'chart',
        ...commonMeta,
        points,
        categories: points.map((p) => p.label),
        series: builtMeasures.map((m) => ({
          key: m.alias,
          label: m.label,
          values: rows.map((r) => roundVal(r[m.alias], m.isDuration)),
          ...(m.isDuration ? { valueFormat: 'duration_minutes' as const } : {}),
        })),
      },
    };
  }

  return { status: 'ok', generatedAt, data: { kind: 'chart', ...commonMeta, points } };
}
