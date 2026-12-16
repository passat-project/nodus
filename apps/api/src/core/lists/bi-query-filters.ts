import {
  ErrorCode,
  type BiBuilderEntitySchemaMeta,
  type BiBuilderFieldMeta,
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
  BI_EXCLUDED_CF_TYPES,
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
        parts.push(Prisma.sql`(${typeCol.expr})::text = ${clause.typeId}`);
      } else if (clause.typeIds.length === 0) {
        parts.push(Prisma.sql`false`);
      } else {
        parts.push(Prisma.sql`(${typeCol.expr})::text = ANY(${clause.typeIds}::text[])`);
      }
      continue;
    }

    if (clause.kind === 'stage_is') {
      const stageCol = spec.columns.stageId;
      if (stageCol) {
        parts.push(Prisma.sql`(${stageCol.expr})::text = ${clause.stageId}`);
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
        parts.push(
          field.numericExpr && typeof clause.value === 'number'
            ? Prisma.sql`${field.numericExpr} = ${clause.value}`
            : Prisma.sql`${asText} = ${String(clause.value ?? '')}`,
        );
        break;
      case 'ne':
        parts.push(
          field.numericExpr && typeof clause.value === 'number'
            ? Prisma.sql`(${field.numericExpr} IS NULL OR ${field.numericExpr} <> ${clause.value})`
            : Prisma.sql`(${field.expr} IS NULL OR ${asText} <> ${String(clause.value ?? '')})`,
        );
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
        if (field.numericExpr && typeof clause.value === 'number') {
          parts.push(Prisma.sql`${field.numericExpr} ${opSql} ${clause.value}`);
        } else {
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

const CF_TYPE_VALUE_KIND: Record<string, BiBuilderFieldMeta['valueKind']> = {
  money: 'money',
  number: 'number',
  duration: 'duration',
  date: 'date',
  datetime: 'date',
  bool: 'boolean',
  enum: 'enum',
  multienum: 'enum',
  user: 'user',
  department: 'department',
  project: 'project',
};

/** Строит `BiBuilderEntitySchemaMeta` (метаданные доступных полей) из декларативной спецификации сущности. */
export function buildBiEntitySchema(spec: BiEntitySqlSpec): BiBuilderEntitySchemaMeta {
  const fields: BiBuilderFieldMeta[] = Object.values(spec.columns).map((col) => ({
    key: col.key,
    label: col.label,
    valueKind: col.type,
    groupable: col.groupable,
    aggregatable: col.aggregatable,
    filterable: col.filterable ?? true,
    group: 'system',
  }));

  for (const def of spec.cfDefs?.values() ?? []) {
    if (BI_EXCLUDED_CF_TYPES.has(def.type)) continue;
    const isNum = def.type === 'number' || def.type === 'duration' || def.type === 'money';
    fields.push({
      key: `cf.${def.id}`,
      label: def.name,
      valueKind: CF_TYPE_VALUE_KIND[def.type] ?? 'text',
      groupable: !isNum,
      aggregatable: isNum,
      filterable: true,
      group: 'custom_field',
    });
  }
  for (const ind of spec.indicatorDefs?.values() ?? []) {
    fields.push({
      key: `ind.${ind.id}`,
      label: ind.name,
      valueKind: ind.kind,
      groupable: ind.kind !== 'number',
      aggregatable: ind.kind === 'number',
      filterable: true,
      group: 'indicator',
    });
  }
  for (const anc of spec.ancestorDefs?.values() ?? []) {
    fields.push({
      key: `ancestor.${anc.kindId}`,
      label: anc.name,
      valueKind: 'text',
      groupable: true,
      aggregatable: false,
      filterable: true,
      group: 'ancestor',
    });
  }

  return { entity: spec.entity, label: spec.label, available: true, fields };
}
