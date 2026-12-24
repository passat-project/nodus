import {
  customFieldIdOfKey,
  indicatorIdOfKey,
  type BiBuilderEntitySchemaMeta,
  type BiBuilderFieldMeta,
  type BiBuilderQuery,
  type DashboardCrossFilters,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { resolveWeekBounds, type PeriodBounds } from '../ports/dashboard-period.js';
import { companyDate, companyTimeZone } from '../time/company-time.js';
import { safeIsoDateExpr, safeIsoTimestamptzInTzExpr } from './bi-query-date-sql.js';
import { BI_EXCLUDED_CF_TYPES, resolveBiField, type BiEntitySqlSpec } from './bi-query-sql.js';

/** Регулярка UUID для sargable-сравнений системных колонок с `::uuid` (сохраняет B-tree индексы, #1616). */
const UUID_STR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Сравнивает системную UUID-колонку через `::uuid` (sargable) без `::text` каста. */
function eqUuidColSql(expr: Prisma.Sql, value: string): Prisma.Sql {
  return UUID_STR_RE.test(value) ? Prisma.sql`(${expr}) = ${value}::uuid` : Prisma.sql`false`;
}

/**
 * Разрешает SQL-выражение даты для фильтрации периода и сортировки таблицы (#1616):
 * если в `bq.dateField` выбрано конкретное поле даты (например `cf.<Дата переработки>`),
 * возвращает безопасное выражение даты/времени этого поля, иначе `spec.dateExpr`.
 */
export function resolvePeriodDateField(
  bq: BiBuilderQuery | undefined,
  spec: BiEntitySqlSpec,
): { expr: Prisma.Sql; isDateOnlyCf: boolean } | null {
  if (bq?.dateField) {
    const resolved = resolveBiField(bq.dateField, spec);
    if (resolved.type === 'date') {
      const cfId = customFieldIdOfKey(bq.dateField);
      if (cfId !== null) {
        const def = spec.cfDefs?.get(cfId);
        if (def?.type === 'date') {
          return {
            expr: safeIsoDateExpr(Prisma.sql`(${resolved.expr})::text`),
            isDateOnlyCf: true,
          };
        }
        return {
          expr: safeIsoTimestamptzInTzExpr(Prisma.sql`(${resolved.expr})::text`, companyTimeZone()),
          isDateOnlyCf: false,
        };
      }
      const indId = indicatorIdOfKey(bq.dateField);
      if (indId !== null) {
        return {
          expr: safeIsoTimestamptzInTzExpr(Prisma.sql`(${resolved.expr})::text`, companyTimeZone()),
          isDateOnlyCf: false,
        };
      }
      return {
        expr: resolved.expr,
        isDateOnlyCf: Boolean(spec.dateOnly && bq.dateField === 'date'),
      };
    }
  }
  return spec.dateExpr ? { expr: spec.dateExpr, isDateOnlyCf: Boolean(spec.dateOnly) } : null;
}

/** Строит SQL-предикат окна периода (`periodBounds`) поверх системной или выбранной даты (`bq.dateField`). */
export function buildBiPeriodClauseSql(
  bounds: PeriodBounds | null,
  bq: BiBuilderQuery | undefined,
  spec: BiEntitySqlSpec,
): Prisma.Sql | null {
  if (!bounds?.from) return null;
  const target = resolvePeriodDateField(bq, spec);
  if (!target) return null;
  if (target.isDateOnlyCf) {
    const fromIso = companyDate(bounds.from);
    const toIso = companyDate(bounds.to);
    return Prisma.sql`${target.expr} >= ${fromIso}::date AND ${target.expr} <= ${toIso}::date`;
  }
  return Prisma.sql`${target.expr} >= ${bounds.from} AND ${target.expr} <= ${bounds.to}`;
}

/**
 * Находит ключи `cf.<uuid>` типа `project` для глобального фильтра `projectId` (#1616):
 * сначала проверяет поля, явно упомянутые в `bq`, а если их нет (например, в KPI-виджете
 * без `groupBy`), берёт все определения типа `project` сущности (обычно 1–2 поля, как «Проект переработки»).
 */
function referencedProjectCfKeys(bq: BiBuilderQuery | undefined, spec: BiEntitySqlSpec): string[] {
  // Fail-closed: без явно переданного per-actor `hiddenProjectIds` поля `cf.*(project)` не участвуют в фильтре (#1616).
  if (!spec.cfDefs || spec.hiddenProjectIds === undefined) return [];
  const candidates = new Set<string>();
  if (bq?.groupBy?.field) candidates.add(bq.groupBy.field);
  if (bq?.seriesBy?.field) candidates.add(bq.seriesBy.field);
  for (const col of bq?.columns ?? []) candidates.add(col);
  for (const clause of bq?.where ?? []) {
    if (clause.kind === 'field') candidates.add(clause.field);
  }
  const explicit: string[] = [];
  for (const key of candidates) {
    const cfId = customFieldIdOfKey(key);
    if (cfId && spec.cfDefs.get(cfId)?.type === 'project') {
      explicit.push(key);
    }
  }
  if (explicit.length > 0) return explicit;
  const fallback: string[] = [];
  for (const def of spec.cfDefs.values()) {
    if (def.type === 'project') fallback.push(`cf.${def.id}`);
    if (fallback.length >= 10) break;
  }
  return fallback;
}

/**
 * Переводит глобальные фильтры шапки и кросс-фильтры полотна (`query.filters`)
 * в параметризованный `Prisma.Sql[]` поверх `BiEntitySqlSpec` (#1616).
 */
export function buildBiCrossFilterClausesSql(
  filters: DashboardCrossFilters | undefined,
  spec: BiEntitySqlSpec,
  bq: BiBuilderQuery | undefined,
): Prisma.Sql[] {
  if (!filters) return [];
  const parts: Prisma.Sql[] = [];

  if (filters.taskTypeId && spec.columns.typeId) {
    parts.push(eqUuidColSql(spec.columns.typeId.expr, filters.taskTypeId));
  }
  if (filters.taskStatus && spec.columns.status) {
    parts.push(Prisma.sql`(${spec.columns.status.expr})::text = ${filters.taskStatus}`);
  }
  if (filters.taskPriority && spec.columns.priority) {
    parts.push(Prisma.sql`(${spec.columns.priority.expr})::text = ${filters.taskPriority}`);
  }
  if (filters.letterDirection && spec.columns.direction) {
    parts.push(Prisma.sql`(${spec.columns.direction.expr})::text = ${filters.letterDirection}`);
  }
  if (filters.letterStageId && spec.columns.stageId) {
    parts.push(eqUuidColSql(spec.columns.stageId.expr, filters.letterStageId));
  }
  if (filters.absenceType && spec.columns.type) {
    parts.push(Prisma.sql`(${spec.columns.type.expr})::text = ${filters.absenceType}`);
  }

  if (filters.userId) {
    const groupField = bq?.groupBy?.field;
    const seriesField = bq?.seriesBy?.field;
    const preferCreator =
      spec.columns.creator && (groupField === 'creator' || seriesField === 'creator');
    if (preferCreator && spec.columns.creator) {
      parts.push(eqUuidColSql(spec.columns.creator.expr, filters.userId));
    } else if (spec.columns.userId) {
      parts.push(eqUuidColSql(spec.columns.userId.expr, filters.userId));
    } else if (spec.columns.assignee && spec.columns.creator) {
      parts.push(
        Prisma.sql`(${eqUuidColSql(spec.columns.assignee.expr, filters.userId)} OR ${eqUuidColSql(spec.columns.creator.expr, filters.userId)})`,
      );
    } else if (spec.columns.assignee) {
      parts.push(eqUuidColSql(spec.columns.assignee.expr, filters.userId));
    }
  }

  if (filters.departmentId) {
    const deptCol = spec.columns.creatorDepartment ?? spec.columns.departmentId;
    if (deptCol) {
      if (filters.departmentId === 'no-department') {
        parts.push(Prisma.sql`${deptCol.expr} IS NULL`);
      } else {
        parts.push(eqUuidColSql(deptCol.expr, filters.departmentId));
      }
    }
  }

  if (filters.projectId) {
    const pidLower = filters.projectId.toLowerCase();
    const hiddenSet = new Set((spec.hiddenProjectIds ?? []).map((id) => id.toLowerCase()));
    const cfProjectKeys = referencedProjectCfKeys(bq, spec);
    const matchers: Prisma.Sql[] = [];
    if (cfProjectKeys.length > 0) {
      for (const cfKey of cfProjectKeys) {
        const cfField = resolveBiField(cfKey, spec);
        if (cfField.multiSelectJsonExpr) {
          matchers.push(
            Prisma.sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${cfField.multiSelectJsonExpr}) AS elem WHERE elem = ${filters.projectId})`,
          );
        } else {
          matchers.push(Prisma.sql`(${cfField.expr})::text = ${filters.projectId}`);
        }
      }
    }
    if (spec.columns.projectId) {
      matchers.push(eqUuidColSql(spec.columns.projectId.expr, filters.projectId));
    } else if (spec.entity === 'projects') {
      // Для сущности `projects` сам `idExpr` — проект; `rbacWhere` уже отсекает скрытые (без оракула, #1616).
      matchers.push(eqUuidColSql(spec.idExpr, filters.projectId));
    }
    // Проверяем `hiddenSet` только если фильтр реально применим к сущности (`matchers.length > 0`),
    // иначе no-op для `letters` без `cf.*(project)` превращался бы в оракул секретного UUID (#1616).
    if (matchers.length > 0) {
      if (hiddenSet.has(pidLower)) {
        parts.push(Prisma.sql`false`);
      } else if (matchers.length === 1) {
        parts.push(matchers[0]!);
      } else {
        parts.push(Prisma.sql`(${Prisma.join(matchers, ' OR ')})`);
      }
    }
  }

  if (filters.weekStart) {
    const weekClause = buildBiPeriodClauseSql(resolveWeekBounds(filters.weekStart), bq, spec);
    if (weekClause) parts.push(weekClause);
  }

  if (filters.customFilters) {
    for (const [key, val] of Object.entries(filters.customFilters)) {
      try {
        const resolved = resolveBiField(key, spec);
        parts.push(Prisma.sql`(${resolved.expr})::text = ${val}`);
      } catch {
        // Неприменимое к данной сущности кастомное поле игнорируем (кросс-фильтр другого виджета).
      }
    }
  }

  return parts;
}

const CF_TYPE_VALUE_KIND: Record<string, BiBuilderFieldMeta['valueKind']> = {
  money: 'money',
  number: 'number',
  duration: 'duration',
  date: 'date',
  datetime: 'date',
  bool: 'boolean',
  enum: 'enum',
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
    // Fail-closed: `cf.*(project)` попадает в схему только если провайдер пробросил `hiddenProjectIds`.
    if (def.type === 'project' && spec.hiddenProjectIds === undefined) continue;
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
