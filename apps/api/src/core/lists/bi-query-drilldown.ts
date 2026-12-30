import {
  ErrorCode,
  type BiBuilderQuery,
  type BiDateBucket,
  type DrilldownQueryBody,
  type DrilldownRecord,
  type DrilldownResponse,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { DomainException } from '../errors/domain-exception.js';
import type { PeriodBounds } from '../ports/dashboard-period.js';
import {
  buildBiCrossFilterClausesSql,
  buildBiPeriodClauseSql,
  resolvePeriodDateField,
} from './bi-query-context-filters.js';
import { multiUnnestAlias } from './bi-query-multi-split.js';
import {
  buildBiFilterClausesSql,
  buildDateBucketSql,
  resolveBiField,
  runWithBiTimeout,
  type BiEntitySqlSpec,
  type ResolvedBiField,
} from './bi-query-sql.js';

export const BI_EMPTY_LABEL = 'Не указано';

/** Соединяет список SQL-условий через `AND`, оборачивая каждое условие в скобки (при пустом списке — `true`). */
export function joinWhereSql(parts: readonly Prisma.Sql[]): Prisma.Sql {
  if (parts.length === 0) return Prisma.sql`true`;
  return Prisma.join(
    parts.map((p) => Prisma.sql`(${p})`),
    ' AND ',
  );
}

/** Строит SQL-выражение оси группировки (с бакетом даты или `LATERAL` для множественных полей, #1748). */
export function buildDimSql(
  field: ResolvedBiField,
  dateBucket?: BiDateBucket,
): { keyExpr: Prisma.Sql; labelExpr: Prisma.Sql } {
  if (field.multiSelectJsonExpr) {
    const col = Prisma.raw(`${multiUnnestAlias(field.key)}.val`);
    return {
      keyExpr: col,
      labelExpr: field.labelForKeyExpr ? field.labelForKeyExpr(col) : col,
    };
  }
  if (field.type === 'date' && dateBucket) {
    return buildDateBucketSql(field.expr, dateBucket);
  }
  return { keyExpr: field.expr, labelExpr: field.labelExpr };
}

/**
 * Строит `LEFT JOIN LATERAL` с одновременным подсчётом `COUNT(*) OVER()::int AS cnt`
 * для множественных полей (`settings.multiple`).
 * `LEFT JOIN` сохраняет записи с пустым массивом в «Не указано», а `.cnt` используется
 * в `buildMultiSumDivisorSql` без повторного коррелированного SubPlan (#1897).
 * Ограничение: не более одного `multienum`-разворачивания на запрос (защита от декартова взрыва).
 */
export function buildUnnestSql(fields: readonly ResolvedBiField[]): Prisma.Sql {
  const joins: Prisma.Sql[] = [];
  const seen = new Set<string>();
  for (const f of fields) {
    if (!f.multiSelectJsonExpr || seen.has(f.key)) continue;
    seen.add(f.key);
    const alias = Prisma.raw(multiUnnestAlias(f.key));
    joins.push(
      Prisma.sql`LEFT JOIN LATERAL (SELECT elem AS val, COUNT(*) OVER()::int AS cnt FROM jsonb_array_elements_text(${f.multiSelectJsonExpr}) AS elem) AS ${alias} ON TRUE`,
    );
  }
  if (joins.length > 1) {
    throw new DomainException(
      ErrorCode.REPORT_QUERY_FIELD_INVALID,
      'Нельзя одновременно группировать по двум множественным полям',
      { reason: 'multiple_unnest_not_supported' },
      422,
    );
  }
  return joins.length > 0 ? Prisma.join(joins, ' ') : Prisma.empty;
}

/** SQL-выражение значения ячейки таблицы `table` для колонки `col`. */
function tableCellExpr(col: ResolvedBiField, idx: number, deferRef: boolean): Prisma.Sql {
  const alias = Prisma.raw(`"c_${idx}"`);
  if (deferRef && col.multiSelectJsonExpr) {
    return Prisma.sql`(${col.multiSelectJsonExpr}) AS ${alias}`;
  }
  if (col.isDuration) {
    return Prisma.sql`(${col.numericExpr ?? col.expr})::float8::text AS ${alias}`;
  }
  const src = deferRef && col.labelForKeyExpr ? col.expr : col.labelExpr;
  return Prisma.sql`(${src})::text AS ${alias}`;
}

/** Исполнитель табличного виджета `table` (мини-список записей конструктора под RLS). */
export async function executeBiTable(
  tx: TransactionClient,
  bq: BiBuilderQuery,
  spec: BiEntitySqlSpec,
  whereSql: Prisma.Sql,
  limit: number,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const requestedCols =
    bq.columns && bq.columns.length > 0
      ? bq.columns.slice(0, 12)
      : Object.keys(spec.columns).slice(0, 5);
  const resolvedCols: ResolvedBiField[] = [];
  for (const key of requestedCols) {
    try {
      resolvedCols.push(resolveBiField(key, spec));
    } catch {
      /* Удалённый атрибут в сохранённой колонке пропускаем толерантно. */
    }
  }
  if (resolvedCols.length === 0) return { status: 'empty', generatedAt, data: null };

  const hasDeferredLabels = resolvedCols.some((col) =>
    Boolean(col.labelForKeyExpr || col.multiSelectJsonExpr),
  );
  const orderExpr = resolvePeriodDateField(bq, spec)?.expr ?? spec.dateExpr ?? spec.idExpr;
  // ID перехода по клику на строку (может отличаться от `idExpr`, например `user_id` у отсутствий).
  const targetIdSql = spec.drilldownIdExpr ?? spec.idExpr;

  // При наличии ссылочных `cf.*` (`labelForKeyExpr`) или множественных полей (`multiSelectJsonExpr`)
  // откладываем скалярные подзапросы и склейку `string_agg` на внешний SELECT поверх `LIMIT ${safeLimit}` строк.
  const dataRows = hasDeferredLabels
    ? await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT
          sub.row_id,
          sub."_total",
          ${Prisma.join(
            resolvedCols.map((col, idx) => {
              const ref = Prisma.raw(`sub."c_${idx}"`);
              if (col.multiSelectJsonExpr) {
                const elemExpr = col.labelForKeyExpr
                  ? col.labelForKeyExpr(Prisma.sql`ms_elem.val`)
                  : Prisma.sql`ms_elem.val`;
                return Prisma.sql`(SELECT string_agg(NULLIF(btrim((${elemExpr})::text), ''), ', ' ORDER BY ms_elem.ord) FROM jsonb_array_elements_text(${ref}) WITH ORDINALITY AS ms_elem(val, ord)) AS ${Prisma.raw(`"c_${idx}"`)}`;
              }
              return col.labelForKeyExpr
                ? Prisma.sql`(${col.labelForKeyExpr(ref)})::text AS ${Prisma.raw(`"c_${idx}"`)}`
                : Prisma.sql`${ref} AS ${Prisma.raw(`"c_${idx}"`)}`;
            }),
            ', ',
          )}
        FROM (
          SELECT
            (${targetIdSql})::text AS row_id,
            COUNT(*) OVER()::int AS "_total",
            ${Prisma.join(
              resolvedCols.map((col, idx) => tableCellExpr(col, idx, true)),
              ', ',
            )}
          FROM ${spec.fromSql}
          WHERE ${whereSql}
          ORDER BY ${orderExpr} DESC NULLS LAST, ${spec.idExpr} ASC
          LIMIT ${safeLimit}
        ) sub
      `
    : await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT
          (${targetIdSql})::text AS row_id,
          COUNT(*) OVER()::int AS "_total",
          ${Prisma.join(
            resolvedCols.map((col, idx) => tableCellExpr(col, idx, false)),
            ', ',
          )}
        FROM ${spec.fromSql}
        WHERE ${whereSql}
        ORDER BY ${orderExpr} DESC NULLS LAST, ${spec.idExpr} ASC
        LIMIT ${safeLimit}
      `;

  const total = Number(dataRows[0]?._total ?? 0);
  if (dataRows.length === 0 || total === 0) return { status: 'empty', generatedAt, data: null };

  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'table',
      total,
      columns: resolvedCols.map((c) => ({
        key: c.key,
        label: c.label,
        ...(c.isDuration ? { format: 'duration_minutes' as const } : {}),
      })),
      rows: dataRows.map((r) => ({
        id: String(r.row_id ?? ''),
        entityKind: spec.drilldownEntityKind,
        cells: Object.fromEntries(
          resolvedCols.map((col, idx) => {
            const v = r[`c_${idx}`];
            if (v === null || v === undefined || v === '') return [col.key, null];
            if (!col.isDuration) return [col.key, String(v)];
            const num = Number(v);
            return [col.key, Number.isFinite(num) ? Math.round(num) : null];
          }),
        ),
      })),
    },
  };
}

const DRILLDOWN_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Строит WHERE-предикат для оси drill-down (`bucketKey` или `seriesKey`) без коррелированного
 * скалярного `SubPlan` на каждую строку (#1616): для UUID/сентинелов сравнивает `keyExpr`,
 * а для текстовых подписей ссылочных `cf.*` использует один `InitPlan`.
 */
function buildDrilldownAxisClauseSql(
  field: ResolvedBiField,
  dim: { keyExpr: Prisma.Sql; labelExpr: Prisma.Sql },
  value: string,
): Prisma.Sql {
  if (value === '__empty__' || value === '__hidden_project__' || DRILLDOWN_UUID_RE.test(value)) {
    return Prisma.sql`COALESCE(NULLIF(btrim((${dim.keyExpr})::text), ''), '__empty__') = ${value}`;
  }
  if (field.labelForKeyExpr) {
    if (value === BI_EMPTY_LABEL) {
      return Prisma.sql`(${dim.keyExpr} IS NULL OR btrim((${dim.keyExpr})::text) = '')`;
    }
    if (field.type === 'project') {
      if (value === 'Скрытый проект')
        return Prisma.sql`(${dim.keyExpr})::text = '__hidden_project__'`;
      if (value === 'Удалённый проект') {
        return Prisma.sql`((${dim.keyExpr})::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND NOT ((${dim.keyExpr})::text = ANY(ARRAY(SELECT p."id"::text FROM "projects" p))))`;
      }
      return Prisma.sql`(${dim.keyExpr})::text IN (SELECT p."id"::text FROM "projects" p WHERE p."name" = ${value})`;
    }
    if (field.type === 'user') {
      return Prisma.sql`((${dim.keyExpr})::text = ${value} OR (${dim.keyExpr})::text IN (SELECT u."id"::text FROM "users" u WHERE u."display_name" = ${value}))`;
    }
    if (field.type === 'department') {
      return Prisma.sql`((${dim.keyExpr})::text = ${value} OR (${dim.keyExpr})::text IN (SELECT d."id"::text FROM "departments" d WHERE d."name" = ${value}))`;
    }
    if (field.type === 'enum') {
      return Prisma.sql`((${dim.keyExpr})::text = ${value} OR (${dim.keyExpr})::text IN (SELECT di."id"::text FROM "dictionary_items" di WHERE di."name" = ${value}))`;
    }
  }
  return Prisma.sql`(COALESCE(NULLIF(btrim((${dim.keyExpr})::text), ''), '__empty__') = ${value} OR COALESCE(NULLIF(btrim((${dim.labelExpr})::text), ''), ${BI_EMPTY_LABEL}) = ${value})`;
}

/**
 * Универсальный исполнитель Drill-down («Показать записи») поверх `BiEntitySqlSpec`
 * и обязательного `rbacWhere` (I8 — чужие секретные записи не попадают).
 */
export async function executeBiDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  spec: BiEntitySqlSpec,
  rbacWhere: readonly Prisma.Sql[],
  periodBounds: PeriodBounds | null,
  extraBucketClauses: readonly Prisma.Sql[] = [],
): Promise<DrilldownResponse> {
  const limit = Math.max(1, Math.min(100, body.limit ?? 30));
  const bq =
    body.query.kind === 'pivot' || body.query.kind === 'table'
      ? body.query.builderQuery
      : 'builderQuery' in body.query
        ? body.query.builderQuery
        : undefined;

  const filters = 'filters' in body.query ? body.query.filters : undefined;
  const clauses: Prisma.Sql[] = [
    ...rbacWhere,
    ...extraBucketClauses,
    ...buildBiCrossFilterClausesSql(filters, spec, bq),
  ];
  const unnestFields: ResolvedBiField[] = [];
  if (bq) {
    clauses.push(...buildBiFilterClausesSql(bq.where, spec));
    if (body.bucketKey && bq.groupBy) {
      const f = resolveBiField(bq.groupBy.field, spec);
      unnestFields.push(f);
      clauses.push(
        buildDrilldownAxisClauseSql(f, buildDimSql(f, bq.groupBy.dateBucket), body.bucketKey),
      );
    }
    if (body.seriesKey && bq.seriesBy) {
      const f = resolveBiField(bq.seriesBy.field, spec);
      unnestFields.push(f);
      clauses.push(
        buildDrilldownAxisClauseSql(f, buildDimSql(f, bq.seriesBy.dateBucket), body.seriesKey),
      );
    }
  }
  const lateralSql = buildUnnestSql(unnestFields);
  const periodClause = buildBiPeriodClauseSql(periodBounds, bq, spec);
  if (periodClause) clauses.push(periodClause);
  const whereSql = joinWhereSql(clauses);
  const subSql = spec.subtitleExpr
    ? Prisma.sql`(${spec.subtitleExpr})::text`
    : Prisma.sql`NULL::text`;
  const orderSql = resolvePeriodDateField(bq, spec)?.expr ?? spec.dateExpr ?? spec.idExpr;
  const targetIdSql = spec.drilldownIdExpr ?? spec.idExpr;

  return runWithBiTimeout(prisma, async (tx) => {
    // Единый запрос с `DISTINCT ON (id)` и оконной функцией `COUNT(*) OVER()` исключает PG 42P10 и двойной скан.
    const rows = await tx.$queryRaw<
      { id: string; title: string | null; subtitle: string | null; _total?: number }[]
    >`
      SELECT sub.id, sub.title, sub.subtitle, COUNT(*) OVER()::int AS "_total"
      FROM (
        SELECT DISTINCT ON (${targetIdSql})
          (${targetIdSql})::text AS id,
          (${spec.titleExpr})::text AS title,
          ${subSql} AS subtitle,
          ${orderSql} AS ord
        FROM ${spec.fromSql} ${lateralSql}
        WHERE ${whereSql}
        ORDER BY ${targetIdSql} ASC, ${orderSql} DESC NULLS LAST
      ) sub
      ORDER BY sub.ord DESC NULLS LAST, sub.id ASC
      LIMIT ${limit}
    `;

    const items: DrilldownRecord[] = rows.map((r) => ({
      id: r.id,
      entityKind: spec.drilldownEntityKind,
      title: r.title || r.id,
      subtitle: r.subtitle ?? undefined,
    }));

    return {
      title: spec.label,
      items,
      total: Number(rows[0]?._total ?? items.length),
    };
  });
}
