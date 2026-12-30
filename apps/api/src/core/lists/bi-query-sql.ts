import {
  ErrorCode,
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  indicatorIdOfKey,
  isMultipleCustomField,
  type BiEntity,
  type BiFieldValueKind,
  type CustomFieldDefinition,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';
import { currencyCodeSql } from './bi-query-currency.js';
import { safeIsoDateExpr } from './bi-query-date-sql.js';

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
/** Регулярка UUID для безопасного каста JSONB-ссылок перед подзапросами имён. */
const UUID_PG_RE = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
export { BI_QUERY_TIMEOUT_MS } from './bi-query-timeout.js';
/**
 * Ссылочные типы кастомных полей на защищаемые сущности, для которых пока нет
 * per-actor SQL-маскировки (проекты `project` поддержаны с маскировкой `hiddenProjectIds`, #1616).
 */
export const BI_EXCLUDED_CF_TYPES = new Set<string>(['task', 'letter', 'node', 'registry_row']);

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
export type BiCfDef = Pick<CustomFieldDefinition, 'id' | 'name' | 'type'> & {
  settings?: CustomFieldDefinition['settings'];
};

/** Описание показателя папки (`ind.<uuid>`) для BI-конструктора. */
export interface BiIndicatorSpec {
  readonly id: string;
  readonly name: string;
  readonly kind: 'number' | 'duration' | 'text' | 'date' | 'boolean';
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
  /** Признак PostgreSQL-колонки типа `DATE` (без времени, как `time_entries.date`): сравнение идёт через `::date` в TZ компании. */
  readonly dateOnly?: boolean;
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
  /** Скрытые секретные проекты актёра (для маскировки `cf.*` типа `project` без утечек, I8). */
  readonly hiddenProjectIds?: readonly string[];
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
  /** Признак поля длительности (значения хранятся и агрегируются в минутах, #2070). */
  readonly isDuration?: boolean;
  /**
   * Пост-агрегационный резолвер подписи для сгруппированного `keySql` (`cf.*` со ссылочными
   * подзапросами `project`/`user`/`department`/`enum`, #1616): выполняется только на итоговых
   * строках после `GROUP BY`, исключая N скалярных SubPlan на каждую строку таблицы.
   */
  readonly labelForKeyExpr?: (keySql: Prisma.Sql) => Prisma.Sql;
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
    const isDuration = sys.type === 'duration';
    const isNum = sys.type === 'number' || isDuration || sys.type === 'money';
    // Длительности агрегируем в точных минутах без деления на 60 (#2070); `scaleDivisor` сохраняем для where-фильтров в часах.
    const numericExpr = isNum
      ? !isDuration && sys.scaleDivisor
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
      scaleDivisor: isDuration ? (sys.scaleDivisor ?? 60) : sys.scaleDivisor,
      ...(isDuration ? { isDuration: true } : {}),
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
      const curr = Prisma.sql`(CASE WHEN jsonb_typeof(${jsonVal}) = 'object' THEN NULLIF(btrim(${jsonVal} ->> 'currencyId'), '') ELSE NULL END)`;
      // В таблицах выводим сумму вместе с кодом валюты (`1500 BYN`), чтобы не терять единицу (#2040).
      const currCode = currencyCodeSql(curr);
      const labelExpr = Prisma.sql`(CASE WHEN ${num} IS NULL THEN '' WHEN ${curr} IS NULL THEN (${num})::text ELSE (${num})::text || ' ' || ${currCode} END)`;
      return {
        key: field,
        label: def.name,
        type: 'money',
        expr: num,
        labelExpr,
        numericExpr: num,
        currencyExpr: curr,
      };
    }

    if (def.type === 'number' || def.type === 'duration') {
      const rawNum = Prisma.sql`(CASE WHEN ${textVal} ~ ${NUMERIC_RE} THEN (${textVal})::numeric ELSE NULL END)`;
      // Длительность (`duration`) хранится и агрегируется в точных минутах (#2070); `scaleDivisor: 60` нужен для where-фильтров в часах.
      const label =
        def.type === 'duration'
          ? Prisma.sql`COALESCE((ROUND(${rawNum}))::int::text, '')`
          : Prisma.sql`COALESCE((${rawNum})::text, '')`;
      return {
        key: field,
        label: def.name,
        type: def.type === 'duration' ? 'duration' : 'number',
        expr: rawNum,
        labelExpr: label,
        numericExpr: rawNum,
        ...(def.type === 'duration' ? { scaleDivisor: 60, isDuration: true } : {}),
      };
    }

    const isMulti = isMultipleCustomField({ type: def.type, settings: def.settings ?? {} });
    const multiArrayExpr = Prisma.sql`(CASE WHEN jsonb_typeof(${jsonVal}) = 'array' THEN ${jsonVal} WHEN jsonb_typeof(${jsonVal}) = 'string' THEN jsonb_build_array(${jsonVal}) ELSE '[]'::jsonb END)`;

    if (def.type === 'project') {
      // Fail-closed (I8, #1616): без явного per-actor `hiddenProjectIds` (даже `[]`)
      // кастомное поле проекта недоступно в BI — исключает утечку секретных проектов.
      if (spec.hiddenProjectIds === undefined) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, `Unknown BI field: ${field}`);
      }
      const hidden = [...spec.hiddenProjectIds];
      const expr =
        hidden.length > 0
          ? Prisma.sql`(CASE WHEN ${textVal} ~ ${UUID_PG_RE} THEN (CASE WHEN (${textVal})::uuid = ANY(${hidden}::uuid[]) THEN '__hidden_project__' ELSE ${textVal} END) ELSE NULL END)`
          : Prisma.sql`(CASE WHEN ${textVal} ~ ${UUID_PG_RE} THEN ${textVal} ELSE NULL END)`;
      const labelForKeyExpr = (keySql: Prisma.Sql) =>
        Prisma.sql`(CASE WHEN ${keySql} = '__hidden_project__' THEN 'Скрытый проект' WHEN ${keySql} ~ ${UUID_PG_RE} THEN COALESCE((SELECT p."name" FROM "projects" p WHERE p."id" = (${keySql})::uuid), 'Удалённый проект') ELSE NULL END)`;
      const maskedMultiExpr = isMulti
        ? hidden.length > 0
          ? Prisma.sql`COALESCE((SELECT jsonb_agg(CASE WHEN elem::uuid = ANY(${hidden}::uuid[]) THEN '__hidden_project__' ELSE elem END) FROM jsonb_array_elements_text(${multiArrayExpr}) AS elem WHERE elem ~ ${UUID_PG_RE}), '[]'::jsonb)`
          : multiArrayExpr
        : undefined;
      return {
        key: field,
        label: def.name,
        type: 'project',
        expr,
        labelExpr: labelForKeyExpr(expr),
        labelForKeyExpr,
        numericExpr: null,
        ...(maskedMultiExpr ? { multiSelectJsonExpr: maskedMultiExpr } : {}),
      };
    }

    if (def.type === 'user' || def.type === 'department' || def.type === 'enum') {
      const labelForKeyExpr =
        def.type === 'user'
          ? (keySql: Prisma.Sql) =>
              Prisma.sql`(CASE WHEN ${keySql} ~ ${UUID_PG_RE} THEN COALESCE((SELECT u."display_name" FROM "users" u WHERE u."id" = (${keySql})::uuid), ${keySql}) ELSE NULL END)`
          : def.type === 'department'
            ? (keySql: Prisma.Sql) =>
                Prisma.sql`(CASE WHEN ${keySql} ~ ${UUID_PG_RE} THEN COALESCE((SELECT d."name" FROM "departments" d WHERE d."id" = (${keySql})::uuid), ${keySql}) ELSE NULL END)`
            : (keySql: Prisma.Sql) =>
                Prisma.sql`(CASE WHEN ${keySql} = '__empty__' THEN NULL WHEN ${keySql} ~ ${UUID_PG_RE} THEN COALESCE((SELECT di."name" FROM "dictionary_items" di WHERE di."id" = (${keySql})::uuid), ${keySql}) ELSE ${keySql} END)`;
      return {
        key: field,
        label: def.name,
        type: def.type,
        expr: textVal,
        labelExpr: labelForKeyExpr(textVal),
        labelForKeyExpr,
        numericExpr: null,
        ...(isMulti ? { multiSelectJsonExpr: multiArrayExpr } : {}),
      };
    }

    if (def.type === 'date') {
      const safeDate = safeIsoDateExpr(textVal);
      const labelExpr = Prisma.sql`COALESCE(to_char(${safeDate}, 'DD.MM.YYYY'), ${textVal})`;
      return {
        key: field,
        label: def.name,
        type: 'date',
        expr: textVal,
        labelExpr,
        numericExpr: null,
      };
    }

    const mappedType: BiFieldValueKind =
      def.type === 'datetime' ? 'date' : def.type === 'bool' ? 'boolean' : 'text';
    return {
      key: field,
      label: def.name,
      type: mappedType,
      expr: textVal,
      labelExpr: textVal,
      numericExpr: null,
      ...(isMulti ? { multiSelectJsonExpr: multiArrayExpr } : {}),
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
    if (def.kind === 'number' || def.kind === 'duration') {
      // Числовой показатель может быть скаляром либо денежным объектом `{ amount, currencyId }`.
      const amountText = Prisma.sql`(${rawV} ->> 'amount')`;
      const num = Prisma.sql`(CASE WHEN jsonb_typeof(${rawV}) = 'object' AND ${amountText} ~ ${NUMERIC_RE} THEN (${amountText})::numeric WHEN ${textVal} ~ ${NUMERIC_RE} THEN (${textVal})::numeric ELSE NULL END)`;
      if (def.kind === 'duration') {
        return {
          key: field,
          label: def.name,
          type: 'duration',
          expr: num,
          labelExpr: Prisma.sql`COALESCE((ROUND(${num}))::int::text, '')`,
          numericExpr: num,
          scaleDivisor: 60,
          isDuration: true,
        };
      }
      const curr = Prisma.sql`(CASE WHEN jsonb_typeof(${rawV}) = 'object' THEN NULLIF(btrim(${rawV} ->> 'currencyId'), '') ELSE NULL END)`;
      const currCode = currencyCodeSql(curr);
      const labelExpr = Prisma.sql`(CASE WHEN ${num} IS NULL THEN '' WHEN ${curr} IS NULL THEN (${num})::text ELSE (${num})::text || ' ' || ${currCode} END)`;
      return {
        key: field,
        label: def.name,
        type: 'number',
        expr: num,
        labelExpr,
        numericExpr: num,
        currencyExpr: curr,
      };
    }
    return {
      key: field,
      label: def.name,
      type: def.kind,
      expr: textVal,
      labelExpr: textVal,
      numericExpr: null,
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
