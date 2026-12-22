import { Prisma } from '../../generated/prisma/client.js';

/** Разрешённые таблицы-владельцы колонки `custom_fields` (строгий allowlist для SQL). */
export type CustomFieldsOwnerTable =
  | 'tasks'
  | 'letters'
  | 'counterparties'
  | 'projects'
  | 'project_nodes'
  | 'users'
  | 'registry_rows'
  | 'resource_bookings';

/**
 * Безопасный подсчёт записей, у которых в JSONB-массиве `custom_fields[fieldId]`
 * лежит > 1 элемента (#1748). Обёртка `CASE WHEN` защищает от ошибки PostgreSQL
 * `22023: cannot get array length of a scalar` (порядок операндов `AND` не гарантирован).
 */
export function countJsonbMultiValuesSql(
  table: CustomFieldsOwnerTable,
  fieldId: string,
): Prisma.Sql {
  const tbl = Prisma.raw(`"${table}"`);
  return Prisma.sql`
    SELECT COUNT(*)::bigint AS count
    FROM ${tbl}
    WHERE CASE
      WHEN jsonb_typeof("custom_fields" -> ${fieldId}::text) = 'array'
        THEN jsonb_array_length("custom_fields" -> ${fieldId}::text) > 1
      ELSE false
    END
  `;
}

/**
 * Нормализация JSONB-массивов длины ≤ 1 при сужении атрибута `multiple: true → false` (#1748):
 * `[x]` разворачивается в скаляр `x`, пустой `[]` удаляет ключ — чтобы SQL-фильтры (`@>`)
 * и BI-агрегации одиночного поля видели все существующие записи без потерь.
 */
export function normalizeJsonbSingleValuesSql(
  table: CustomFieldsOwnerTable,
  fieldId: string,
): Prisma.Sql {
  const tbl = Prisma.raw(`"${table}"`);
  return Prisma.sql`
    UPDATE ${tbl}
    SET "custom_fields" = CASE
      WHEN jsonb_typeof("custom_fields" -> ${fieldId}::text) = 'array'
        THEN CASE
          WHEN jsonb_array_length("custom_fields" -> ${fieldId}::text) = 1
            THEN jsonb_set(
              "custom_fields",
              ARRAY[${fieldId}::text],
              ("custom_fields" -> ${fieldId}::text) -> 0
            )
          WHEN jsonb_array_length("custom_fields" -> ${fieldId}::text) = 0
            THEN "custom_fields" - ${fieldId}::text
          ELSE "custom_fields"
        END
      ELSE "custom_fields"
    END
    WHERE CASE
      WHEN jsonb_typeof("custom_fields" -> ${fieldId}::text) = 'array'
        THEN jsonb_array_length("custom_fields" -> ${fieldId}::text) <= 1
      ELSE false
    END
  `;
}
