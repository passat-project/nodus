import {
  ErrorCode,
  type BiDateBucket,
  type BiMeasure,
  type ConditionPredicate,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { DomainException } from '../errors/domain-exception.js';
import { companyTimeZone } from '../time/company-time.js';
import {
  BI_QUERY_TIMEOUT_MS,
  resolveBiField,
  type BiEntitySqlSpec,
  type ResolvedBiField,
} from './bi-query-sql.js';

/** Строит SQL-выражение бакетирования даты по часовому поясу компании. */
export function buildDateBucketSql(
  expr: Prisma.Sql,
  bucket: BiDateBucket,
): { keyExpr: Prisma.Sql; labelExpr: Prisma.Sql } {
  const tz = companyTimeZone();
  const unit =
    bucket === 'day'
      ? 'day'
      : bucket === 'week'
        ? 'week'
        : bucket === 'month'
          ? 'month'
          : bucket === 'quarter'
            ? 'quarter'
            : 'year';
  const truncated = Prisma.sql`date_trunc(${unit}, CASE WHEN (${expr})::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN left((${expr})::text, 10)::timestamp WHEN (${expr})::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN ((${expr})::text)::timestamptz AT TIME ZONE ${tz} ELSE NULL END)`;
  const fmt =
    bucket === 'day'
      ? 'DD.MM.YYYY'
      : bucket === 'week'
        ? 'IYYY-"W"IW'
        : bucket === 'month'
          ? 'MM.YYYY'
          : bucket === 'quarter'
            ? '"Q"Q YYYY'
            : 'YYYY';
  return {
    keyExpr: Prisma.sql`to_char(${truncated}, 'YYYY-MM-DD')`,
    labelExpr: Prisma.sql`to_char(${truncated}, ${fmt})`,
  };
}

/** Строит SQL-агрегат меры (`count`, `sum`, `avg`, `min`, `max`, `filled`, `share_pct`). */
export function buildMeasureSql(
  measure: BiMeasure,
  spec: BiEntitySqlSpec,
): { sql: Prisma.Sql; resolvedField: ResolvedBiField | null } {
  if (measure.fn === 'count') {
    return { sql: Prisma.sql`COUNT(DISTINCT ${spec.idExpr})::float8`, resolvedField: null };
  }
  if (!measure.field) {
    throw new DomainException(
      ErrorCode.REPORT_QUERY_FIELD_INVALID,
      `Для агрегации «${measure.fn}» требуется выбрать поле`,
      { field: measure.fn, reason: 'measure_field_required' },
      422,
    );
  }
  const field = resolveBiField(measure.field, spec);
  if (measure.fn === 'filled') {
    return {
      sql: Prisma.sql`COUNT(DISTINCT CASE WHEN ${field.expr} IS NOT NULL AND NULLIF(btrim((${field.expr})::text), '') IS NOT NULL THEN ${spec.idExpr} END)::float8`,
      resolvedField: field,
    };
  }
  if (measure.fn === 'share_pct') {
    return {
      sql: Prisma.sql`ROUND((100.0 * COUNT(DISTINCT CASE WHEN ${field.expr} IS NOT NULL AND NULLIF(btrim((${field.expr})::text), '') IS NOT NULL THEN ${spec.idExpr} END) / NULLIF(COUNT(DISTINCT ${spec.idExpr}), 0))::numeric, 1)::float8`,
      resolvedField: field,
    };
  }
  if (!field.numericExpr) {
    throw new DomainException(
      ErrorCode.REPORT_QUERY_FIELD_INVALID,
      `Недопустимое поле отчёта: ${measure.field}`,
      { field: measure.field, reason: 'measure_requires_numeric_field' },
      422,
    );
  }
  switch (measure.fn) {
    case 'sum':
      return {
        sql: Prisma.sql`COALESCE(SUM(${field.numericExpr}), 0)::float8`,
        resolvedField: field,
      };
    case 'avg':
      return {
        sql: Prisma.sql`COALESCE(AVG(${field.numericExpr}), 0)::float8`,
        resolvedField: field,
      };
    case 'min':
      return {
        sql: Prisma.sql`COALESCE(MIN(${field.numericExpr}), 0)::float8`,
        resolvedField: field,
      };
    case 'max':
      return {
        sql: Prisma.sql`COALESCE(MAX(${field.numericExpr}), 0)::float8`,
        resolvedField: field,
      };
  }
}

const UUID_STR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Переводит массив пользовательских фильтров `ConditionPredicate[]` в параметризованный `Prisma.Sql[]`. */
export function buildBiFilterClausesSql(
  clauses: readonly ConditionPredicate[],
  spec: BiEntitySqlSpec,
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [];
  for (const clause of clauses) {
    if (clause.kind === 'type_is' || clause.kind === 'type_in') {
      const typeCol = spec.columns.typeId ?? spec.columns.processTypeId ?? spec.columns.kindId;
      if (!typeCol) continue;
      if (clause.kind === 'type_is') {
        parts.push(
          UUID_STR_RE.test(clause.typeId)
            ? Prisma.sql`(${typeCol.expr}) = ${clause.typeId}::uuid`
            : Prisma.sql`false`,
        );
      } else {
        const validIds = clause.typeIds.filter((id) => UUID_STR_RE.test(id));
        parts.push(
          validIds.length === 0
            ? Prisma.sql`false`
            : Prisma.sql`(${typeCol.expr}) = ANY(${validIds}::uuid[])`,
        );
      }
      continue;
    }

    if (clause.kind === 'stage_is') {
      const stageCol = spec.columns.stageId;
      if (stageCol) {
        parts.push(
          UUID_STR_RE.test(clause.stageId)
            ? Prisma.sql`(${stageCol.expr}) = ${clause.stageId}::uuid`
            : Prisma.sql`false`,
        );
      }
      continue;
    }

    if (clause.kind === 'system_state') {
      const statusCol = spec.columns.status;
      if (statusCol) {
        parts.push(Prisma.sql`(${statusCol.expr})::text = ${clause.state}`);
      }
      continue;
    }

    if (clause.kind === 'outcome') {
      const outcomeCol = spec.columns.stageOutcome;
      if (outcomeCol) {
        parts.push(Prisma.sql`(${outcomeCol.expr})::text = ${clause.outcome}`);
      }
      continue;
    }

    if (clause.kind !== 'field') {
      continue;
    }

    const field = resolveBiField(clause.field, spec);
    const asText = Prisma.sql`(${field.expr})::text`;
    switch (clause.op) {
      case 'not_filled':
        parts.push(Prisma.sql`(${field.expr} IS NULL OR btrim(${asText}) = '')`);
        break;
      case 'filled':
        parts.push(Prisma.sql`(${field.expr} IS NOT NULL AND btrim(${asText}) <> '')`);
        break;
      case 'eq':
        if (
          field.numericExpr &&
          typeof clause.value === 'number' &&
          Number.isFinite(clause.value)
        ) {
          parts.push(Prisma.sql`${field.numericExpr} = ${clause.value}`);
        } else if (!field.numericExpr || (clause.value !== undefined && clause.value !== '')) {
          parts.push(Prisma.sql`${asText} = ${String(clause.value ?? '')}`);
        }
        break;
      case 'ne':
        if (
          field.numericExpr &&
          typeof clause.value === 'number' &&
          Number.isFinite(clause.value)
        ) {
          parts.push(
            Prisma.sql`(${field.numericExpr} IS NULL OR ${field.numericExpr} <> ${clause.value})`,
          );
        } else if (!field.numericExpr || (clause.value !== undefined && clause.value !== '')) {
          parts.push(
            Prisma.sql`(${field.expr} IS NULL OR ${asText} <> ${String(clause.value ?? '')})`,
          );
        }
        break;
      case 'in_any': {
        const values = Array.isArray(clause.value) ? clause.value.map(String) : [];
        if (values.length === 0) parts.push(Prisma.sql`false`);
        else parts.push(Prisma.sql`${asText} = ANY(${values}::text[])`);
        break;
      }
      case 'contains': {
        const pattern = `%${escapeLikePattern(String(clause.value ?? ''))}%`;
        parts.push(Prisma.sql`${asText} ILIKE ${pattern} ESCAPE '\\'`);
        break;
      }
      case 'not_contains': {
        const pattern = `%${escapeLikePattern(String(clause.value ?? ''))}%`;
        parts.push(
          Prisma.sql`(${field.expr} IS NULL OR NOT (${asText} ILIKE ${pattern} ESCAPE '\\'))`,
        );
        break;
      }
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte': {
        const opSql =
          clause.op === 'gt'
            ? Prisma.raw('>')
            : clause.op === 'gte'
              ? Prisma.raw('>=')
              : clause.op === 'lt'
                ? Prisma.raw('<')
                : Prisma.raw('<=');
        if (
          field.numericExpr &&
          typeof clause.value === 'number' &&
          Number.isFinite(clause.value)
        ) {
          parts.push(Prisma.sql`${field.numericExpr} ${opSql} ${clause.value}`);
        } else if (!field.numericExpr) {
          parts.push(Prisma.sql`${asText} ${opSql} ${String(clause.value ?? '')}`);
        }
        break;
      }
    }
  }
  return parts;
}

/** Выполняет BI-запрос внутри транзакции с жёстким `SET LOCAL statement_timeout = '5000'`. */
export async function runWithBiTimeout<T>(
  prisma: PrismaService,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${BI_QUERY_TIMEOUT_MS}'`);
        return fn(tx);
      },
      // Интерактивный таймаут Prisma выше PG `statement_timeout`, чтобы PG 57014 всегда срабатывал первым.
      { timeout: BI_QUERY_TIMEOUT_MS + 2000 },
    );
  } catch (error) {
    if (isPgTimeoutError(error)) {
      throw new DomainException(
        ErrorCode.REPORT_QUERY_TIMEOUT,
        'Превышено время выполнения запроса отчёта (5 сек)',
        undefined,
        504,
      );
    }
    throw error;
  }
}

/** Распознаёт ошибку превышения `statement_timeout` PostgreSQL (SQLSTATE `57014`). */
export function isPgTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as {
    code?: unknown;
    meta?: { code?: unknown; message?: unknown };
    message?: unknown;
  };
  if (e.code === '57014' || e.meta?.code === '57014') return true;
  const msg = String(e.meta?.message ?? e.message ?? '');
  return msg.includes('57014') || msg.toLowerCase().includes('statement timeout');
}

export { buildBiEntitySchema } from './bi-query-context-filters.js';
