import {
  customFieldIdOfKey,
  type BiBuilderQuery,
  type DashboardCrossFilters,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import {
  resolveBiField,
  type BiCfDef,
  type BiEntitySqlSpec,
  type ResolvedBiField,
} from './bi-query-sql.js';

/** Преобразует запись определения кастомного поля из Prisma/порта в `BiCfDef` с сохранением `settings`. */
export function toBiCfDef(row: {
  id: string;
  name: string;
  type: string;
  settings?: unknown;
}): BiCfDef {
  return {
    id: row.id,
    name: row.name,
    type: row.type as BiCfDef['type'],
    settings: (row.settings ?? {}) as Record<string, unknown>,
  };
}

/**
 * Находит ключи `cf.<uuid>` типа `project` для глобального фильтра `projectId` (#1616):
 * сначала проверяет поля, явно упомянутые в `bq`, а если их нет (например, в KPI-виджете
 * без `groupBy`), берёт все определения типа `project` сущности (обычно 1–2 поля, как «Проект переработки»).
 */
export function referencedProjectCfKeys(
  bq: BiBuilderQuery | undefined,
  spec: BiEntitySqlSpec,
): string[] {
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

/** Возвращает первое множественное поле среди осей группировки (`groupBy`/`seriesBy`), если оно есть. */
export function pickUnnestMultiField(
  fields: readonly (ResolvedBiField | null | undefined)[],
): ResolvedBiField | undefined {
  return fields.find((f): f is ResolvedBiField => Boolean(f?.multiSelectJsonExpr));
}

/**
 * Вычисляет SQL-делитель для равномерного распределения `SUM` по выбранным элементам
 * множественного поля (`unnestField` из `groupBy`/`seriesBy` и/или активные фильтры
 * `filters.projectId` / `filters.customFilters`), исключая двойное деление одного поля (#1897).
 */
export function buildMultiSumDivisorSql(
  unnestField: { key: string; multiSelectJsonExpr?: Prisma.Sql } | undefined,
  filters: DashboardCrossFilters | undefined,
  spec: BiEntitySqlSpec,
  bq: BiBuilderQuery | undefined,
): Prisma.Sql | undefined {
  const divisors: Prisma.Sql[] = [];
  const appliedKeys = new Set<string>();

  if (unnestField?.multiSelectJsonExpr) {
    appliedKeys.add(unnestField.key);
    divisors.push(Prisma.sql`GREATEST(jsonb_array_length(${unnestField.multiSelectJsonExpr}), 1)`);
  }

  if (filters?.projectId) {
    const pidLower = filters.projectId.toLowerCase();
    const hiddenSet = new Set((spec.hiddenProjectIds ?? []).map((id) => id.toLowerCase()));
    if (!hiddenSet.has(pidLower)) {
      for (const cfKey of referencedProjectCfKeys(bq, spec)) {
        if (appliedKeys.has(cfKey)) continue;
        const cfField = resolveBiField(cfKey, spec);
        if (!cfField.multiSelectJsonExpr) continue;
        appliedKeys.add(cfKey);
        // Делим только записи, реально сматчившиеся по этому множественному полю (не по `t.project_id`).
        divisors.push(
          Prisma.sql`(CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(${cfField.multiSelectJsonExpr}) AS elem WHERE elem = ${filters.projectId}) THEN GREATEST(jsonb_array_length(${cfField.multiSelectJsonExpr}), 1) ELSE 1 END)`,
        );
        break;
      }
    }
  }

  if (filters?.customFilters) {
    for (const [key, val] of Object.entries(filters.customFilters)) {
      if (val === '__empty__' || appliedKeys.has(key)) continue;
      try {
        const resolved = resolveBiField(key, spec);
        if (!resolved.multiSelectJsonExpr) continue;
        appliedKeys.add(key);
        divisors.push(Prisma.sql`GREATEST(jsonb_array_length(${resolved.multiSelectJsonExpr}), 1)`);
      } catch {
        // Неприменимое к сущности поле пропускаем.
      }
    }
  }

  if (divisors.length === 0) return undefined;
  return divisors.length === 1 ? divisors[0] : Prisma.join(divisors, ' * ');
}
