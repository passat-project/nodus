import { ErrorCode, type FilterOp } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { buildSmartSearchSql } from '../../../core/search/smart-search-sql.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { FilterSqlSpec } from '../../../core/lists/filter-tree-sql.js';
import type { ListCfDef } from '../../../core/lists/list-ext-sql.js';

/**
 * SQL-спецификация универсального фильтра `FilterGroup` для Контрагентов (#1319).
 * Покрывает все поля `LIST_SYSTEM_FIELDS_BY_ENTITY.counterparty`
 * (`shortName`, `fullName`, `unp`, `address`, `archived`, `createdAt`)
 * и кастомные атрибуты `c.custom_fields` (`cf.*`).
 */
export function counterpartyFilterSqlSpec(
  defs: ReadonlyMap<string, ListCfDef>,
  hiddenProjectIds: readonly string[] = [],
): FilterSqlSpec {
  return {
    cfColumn: Prisma.sql`c.custom_fields`,
    defs,
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    fields: {
      shortName: { kind: 'text', expr: Prisma.sql`c.short_name` },
      fullName: { kind: 'text', expr: Prisma.sql`c.full_name` },
      unp: { kind: 'text', expr: Prisma.sql`c.unp` },
      address: { kind: 'text', expr: Prisma.sql`c.address` },
      archived: {
        kind: 'custom_sql',
        build: (op, value) => archivedBoolSql(op, value),
      },
      createdAt: { kind: 'timestamptz', expr: Prisma.sql`c.created_at` },
    },
  };
}

function invalidArchived(reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'Filter field is not applicable',
    { field: 'archived', reason },
    422,
  );
}

/** Перевод булева поля `archived` в SQL-проверку `c.archived_at IS [NOT] NULL`. */
function archivedBoolSql(op: FilterOp, value: unknown): Prisma.Sql {
  if (op === 'empty') return Prisma.sql`(c.archived_at IS NULL)`;
  if (op === 'not_empty') return Prisma.sql`(c.archived_at IS NOT NULL)`;
  if (typeof value !== 'boolean') invalidArchived('value_type_mismatch');
  if (op === 'eq') {
    return value ? Prisma.sql`(c.archived_at IS NOT NULL)` : Prisma.sql`(c.archived_at IS NULL)`;
  }
  if (op === 'ne') {
    return value ? Prisma.sql`(c.archived_at IS NULL)` : Prisma.sql`(c.archived_at IS NOT NULL)`;
  }
  invalidArchived('op_not_supported');
}

/** Собирает параметризованный SQL-запрос страницы контрагентов с `extraFilter` и keyset-курсором. */
export function buildCounterpartyPageSql(
  filter: { search?: string; includeArchived: boolean; extraFilter: Prisma.Sql },
  after: { shortName: string; id: string } | null,
  limit: number,
): Prisma.Sql {
  const parts: Prisma.Sql[] = [filter.extraFilter];
  if (!filter.includeArchived) parts.push(Prisma.sql`c.archived_at IS NULL`);
  const search = filter.search?.trim();
  if (search) {
    // Умный многословный поиск с ё↔е и игнорированием кавычек/дефисов/пробелов в названиях и УНП (#1964).
    parts.push(
      buildSmartSearchSql(search, [
        { expr: Prisma.sql`c.short_name`, compact: true },
        { expr: Prisma.sql`c.full_name`, compact: true },
        ...(/\d/u.test(search) ? [{ expr: Prisma.sql`c.unp`, compact: true }] : []),
      ]),
    );
  }
  if (after) {
    parts.push(Prisma.sql`(c.short_name, c.id) > (${after.shortName}, ${after.id}::uuid)`);
  }
  return Prisma.sql`
    SELECT c.id::text AS id, c.short_name AS "shortName", c.full_name AS "fullName",
           c.unp, c.address, c.email, c.phone, c.custom_fields AS "customFields",
           c.archived_at AS "archivedAt", c.created_at AS "createdAt", c.updated_at AS "updatedAt"
    FROM counterparties c
    WHERE ${Prisma.join(parts, ' AND ')}
    ORDER BY c.short_name ASC, c.id ASC
    LIMIT ${limit + 1}
  `;
}
