import {
  ErrorCode,
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  indicatorIdOfKey,
  type BiEntity,
  type BiFieldValueKind,
  type CustomFieldDefinition,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';

export {
  buildBiEntitySchema,
  buildBiFilterClausesSql,
  buildDateBucketSql,
  buildMeasureSql,
  isPgTimeoutError,
  runWithBiTimeout,
} from './bi-query-filters.js';

/** Безопасный регулярный шаблон числа в JSONB (мусор → NULL, без 500). */
const NUMERIC_RE = '^-?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]+)?$';
/** Таймаут SQL-запроса BI-конструктора (мс): защищает БД от тяжёлых агрегатов. */
export const BI_QUERY_TIMEOUT_MS = 5000;
/**
 * Ссылочные типы кастомных полей на защищаемые сущности исключены из BI-конструктора
 * до внедрения per-actor SQL-маскировки целей (защита от утечки UUID секретных сущностей, I8).
 */
export const BI_EXCLUDED_CF_TYPES = new Set<string>([
  'project',
  'task',
  'letter',
  'node',
  'registry_row',
]);

/** Описание одной системной колонки сущности в allowlist BI-конструктора. */
export interface BiColumnSpec {
  readonly key: string;
  readonly label: string;
  readonly type: BiFieldValueKind;
  /** SQL-выражение значения (например `Prisma.sql\`t.status\``). */
  readonly expr: Prisma.Sql;
  /** SQL-выражение человекочитаемой подписи при группировке (по умолчанию равно `expr`). */
  readonly labelExpr?: Prisma.Sql;
  /** Можно ли группировать по этой колонке. */
  readonly groupable: boolean;
  /** Можно ли агрегировать (SUM/AVG/MIN/MAX). */
  readonly aggregatable: boolean;
  /** Фильтруемое поле (по умолчанию `true`). */
  readonly filterable?: boolean;
  /** Коэффициент деления для числовых колонок (например `60` для `minutes → hours`). */
  readonly scaleDivisor?: number;
}

/** Описание кастомного поля для BI-конструктора. */
export type BiCfDef = Pick<CustomFieldDefinition, 'id' | 'name' | 'type'>;

/** Описание показателя папки (`ind.<uuid>`) для BI-конструктора. */
export interface BiIndicatorSpec {
  readonly id: string;
  readonly name: string;
  readonly kind: 'number' | 'text' | 'date' | 'boolean';
}

/** Описание вида родительской папки (`ancestor.<kindId>`) для BI-конструктора. */
export interface BiAncestorSpec {
  readonly kindId: string;
  readonly name: string;
}

/** Полная декларативная спецификация SQL-источника сущности BI-конструктора. */
export interface BiEntitySqlSpec {
  readonly entity: BiEntity;
  readonly label: string;
  /** Базовый `FROM ... JOIN ...` с алиасами. */
  readonly fromSql: Prisma.Sql;
  /** SQL-выражение ID записи (для COUNT и уникальности строк таблицы). */
  readonly idExpr: Prisma.Sql;
  /** Опциональное SQL-выражение ID карточки для перехода из drill-down (если отличается от `idExpr`). */
  readonly drilldownIdExpr?: Prisma.Sql;
  /** SQL-выражение заголовка записи в drill-down. */
  readonly titleExpr: Prisma.Sql;
  /** Опциональное SQL-выражение подзаголовка записи в drill-down. */
  readonly subtitleExpr?: Prisma.Sql;
  /** Колонка даты, к которой применяется период дашборда. */
  readonly dateExpr?: Prisma.Sql;
  /** Тип карточки для перехода из drill-down (`task` | `project` | `letter` | `user` | ...). */
  readonly drilldownEntityKind:
    'task' | 'project' | 'letter' | 'user' | 'counterparty' | 'kb_page' | 'registry_row' | 'file';
  /** Allowlist системных колонок сущности. */
  readonly columns: Readonly<Record<string, BiColumnSpec>>;
  /** JSONB-колонка кастомных атрибутов (`cf.<uuid>`). */
  readonly cfColumn?: Prisma.Sql;
  readonly cfDefs?: ReadonlyMap<string, BiCfDef>;
  /** JSONB-колонка показателей (`ind.<uuid>`). */
  readonly indicatorColumn?: Prisma.Sql;
  readonly indicatorDefs?: ReadonlyMap<string, BiIndicatorSpec>;
  /** JSONB-колонка предков (`ancestor.<kindId>`). */
  readonly ancestorColumn?: Prisma.Sql;
  readonly ancestorDefs?: ReadonlyMap<string, BiAncestorSpec>;
  /** Реестры (только для `registry_rows`). */
  readonly registries?: readonly { id: string; name: string }[];
}

/** Разрешённое поле BI-запроса: SQL-выражения и метаинформация. */
export interface ResolvedBiField {
  readonly key: string;
  readonly label: string;
  readonly type: BiFieldValueKind;
  readonly expr: Prisma.Sql;
  readonly labelExpr: Prisma.Sql;
  readonly numericExpr: Prisma.Sql | null;
  /** Для `money`: SQL-выражение кода валюты для проверки смешивания валют (C3). */
  readonly currencyExpr?: Prisma.Sql;
  /** Для `multi_select`: массив JSONB для `LATERAL jsonb_array_elements_text` (C3). */
  readonly multiSelectJsonExpr?: Prisma.Sql;
  readonly scaleDivisor?: number;
}

/** Кидает 422 `REPORT_QUERY_FIELD_INVALID` при любом неразрешённом поле. */
function invalidField(field: string, reason: string): never {
  throw new DomainException(
    ErrorCode.REPORT_QUERY_FIELD_INVALID,
    'Недопустимое поле в запросе отчёта',
    { field, reason },
    422,
  );
}

/**
 * Безопасно переводит ключ поля (`status`, `cf.<uuid>`, `ind.<uuid>`, `ancestor.<kindId>`)
 * в параметризованный `Prisma.Sql` строго по allowlist `spec` (ноль SQL-инъекций).
 */
export function resolveBiField(field: string, spec: BiEntitySqlSpec): ResolvedBiField {
  const sys = Object.hasOwn(spec.columns, field) ? spec.columns[field] : undefined;
  if (sys) {
    const isNum = sys.type === 'number' || sys.type === 'money';
    const numericExpr = isNum
      ? sys.scaleDivisor
        ? Prisma.sql`((${sys.expr})::numeric / ${sys.scaleDivisor})`
        : Prisma.sql`(${sys.expr})::numeric`
      : null;
    return {
      key: sys.key,
      label: sys.label,
      type: sys.type,
      expr: sys.expr,
      labelExpr: sys.labelExpr ?? sys.expr,
      numericExpr,
      scaleDivisor: sys.scaleDivisor,
    };
  }

  const cfId = customFieldIdOfKey(field);
  if (cfId !== null) {
    if (!spec.cfColumn) invalidField(field, 'cf_not_supported');
    const def = spec.cfDefs?.get(cfId);
    if (!def || BI_EXCLUDED_CF_TYPES.has(def.type)) invalidField(field, 'unknown_custom_field');
    const jsonVal = Prisma.sql`(${spec.cfColumn} -> ${def.id})`;
    const textVal = Prisma.sql`(${jsonVal} #>> '{}')`;

    if (def.type === 'money') {
      const amountText = Prisma.sql`(${jsonVal} ->> 'amount')`;
      const num = Prisma.sql`(CASE WHEN jsonb_typeof(${jsonVal}) = 'object' AND ${amountText} ~ ${NUMERIC_RE} THEN (${amountText})::numeric ELSE NULL END)`;
      const curr = Prisma.sql`(CASE WHEN jsonb_typeof(${jsonVal}) = 'object' THEN NULLIF(btrim(${jsonVal} ->> 'currency'), '') ELSE NULL END)`;
      return {
        key: field,
        label: def.name,
        type: 'money',
        expr: num,
        labelExpr: Prisma.sql`COALESCE((${num})::text, '')`,
        numericExpr: num,
        currencyExpr: curr,
      };
    }

    if (def.type === 'number' || def.type === 'duration') {
      const num = Prisma.sql`(CASE WHEN ${textVal} ~ ${NUMERIC_RE} THEN (${textVal})::numeric ELSE NULL END)`;
      return {
        key: field,
        label: def.name,
        type: 'number',
        expr: num,
        labelExpr: Prisma.sql`COALESCE((${num})::text, '')`,
        numericExpr: num,
      };
    }

    if (def.type === 'multienum') {
      return {
        key: field,
        label: def.name,
        type: 'enum',
        expr: textVal,
        labelExpr: textVal,
        numericExpr: null,
        multiSelectJsonExpr: Prisma.sql`(CASE WHEN jsonb_typeof(${jsonVal}) = 'array' THEN ${jsonVal} ELSE '[]'::jsonb END)`,
      };
    }

    const mappedType: BiFieldValueKind =
      def.type === 'date' || def.type === 'datetime'
        ? 'date'
        : def.type === 'bool'
          ? 'boolean'
          : def.type === 'enum'
            ? 'enum'
            : def.type === 'user'
              ? 'user'
              : 'text';
    return {
      key: field,
      label: def.name,
      type: mappedType,
      expr: textVal,
      labelExpr: textVal,
      numericExpr: null,
    };
  }

  const indId = indicatorIdOfKey(field);
  if (indId !== null) {
    if (!spec.indicatorColumn) invalidField(field, 'indicator_not_supported');
    const def = spec.indicatorDefs?.get(indId);
    if (!def) invalidField(field, 'unknown_indicator');
    // Материализованный показатель папки хранится как `{ "<id>": { kind, v, ... } }` (#865).
    const rawV = Prisma.sql`(${spec.indicatorColumn} -> ${def.id} -> 'v')`;
    const textVal = Prisma.sql`(${rawV} #>> '{}')`;
    const isNum = def.kind === 'number';
    const num = isNum
      ? Prisma.sql`(CASE WHEN ${textVal} ~ ${NUMERIC_RE} THEN (${textVal})::numeric ELSE NULL END)`
      : null;
    return {
      key: field,
      label: def.name,
      type: def.kind,
      expr: isNum ? num! : textVal,
      labelExpr: textVal,
      numericExpr: num,
    };
  }

  const ancId = ancestorKindIdOfKey(field);
  if (ancId !== null) {
    if (!spec.ancestorColumn) invalidField(field, 'ancestor_not_supported');
    const def = spec.ancestorDefs?.get(ancId);
    if (!def) invalidField(field, 'unknown_ancestor_kind');
    // Карта предков из CTE `tree` хранит `{ id, name, sortKey }` (#469).
    const nameVal = Prisma.sql`(${spec.ancestorColumn} -> ${def.kindId} ->> 'name')`;
    return {
      key: field,
      label: def.name,
      type: 'text',
      expr: nameVal,
      labelExpr: nameVal,
      numericExpr: null,
    };
  }

  invalidField(field, 'unknown_field');
}
