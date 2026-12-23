import { Prisma } from '../../generated/prisma/client.js';
import type { FilterSqlSpec } from '../../core/lists/filter-tree-sql.js';
import type { ListCfDef } from '../../core/lists/list-ext-sql.js';

/**
 * SQL-спецификация универсального фильтра `FilterGroup` для Сотрудников (#1319).
 * Покрывает все системные поля `LIST_SYSTEM_FIELDS_BY_ENTITY.employee`
 * (`fullName`, `email`, `department`, `position`, `manager`, `status`, `createdAt`)
 * и кастомные атрибуты `u.custom_fields` (`cf.*`).
 */
export function userFilterSqlSpec(
  defs: ReadonlyMap<string, ListCfDef>,
  hiddenProjectIds: readonly string[] = [],
): FilterSqlSpec {
  return {
    cfColumn: Prisma.sql`u.custom_fields`,
    defs,
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    fields: {
      fullName: { kind: 'text', expr: Prisma.sql`u.display_name` },
      email: { kind: 'text', expr: Prisma.sql`u.email` },
      // Поддерживает как прямой UUID отдела, так и ActorToken (`deptIdsByToken`).
      department: { kind: 'department', expr: Prisma.sql`u.department_id` },
      position: { kind: 'uuid', expr: Prisma.sql`u.position_id` },
      manager: { kind: 'actor', expr: Prisma.sql`u.manager_id` },
      // В БД `users.status` — PG enum `UserStatus`; каст к text нужен для `= ANY(...::text[])`.
      status: { kind: 'enum', expr: Prisma.sql`u.status::text` },
      createdAt: { kind: 'timestamptz', expr: Prisma.sql`u.created_at` },
    },
  };
}
