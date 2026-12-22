import { Injectable, Optional } from '@nestjs/common';
import type { FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import {
  filterTreeHasField,
  type FilterTreeEvalContext,
} from '../../../core/ports/filter-tree-eval.port.js';
import { userFilterSqlSpec } from '../user-filter-sql.js';
import { UsersRepository } from '../users.repository.js';
import type { EmployeeFieldValuesReader } from './employee-field-values.port.js';

/**
 * Реализация порта значений атрибутов сотрудников (#814): счётчик по колонке
 * `users.custom_fields`. Читает владелец таблицы — directory (I3).
 */
@Injectable()
export class EmployeeFieldValuesProvider implements EmployeeFieldValuesReader {
  constructor(
    private readonly users: UsersRepository,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  countValues(fieldId: string): Promise<number> {
    return this.users.countCustomFieldValues(fieldId);
  }

  /** Число карточек сотрудников с > 1 значением в массиве атрибута (#1748). */
  countMultiValues(fieldId: string): Promise<number> {
    return this.users.countCustomFieldMultiValues(fieldId);
  }

  /** Число сотрудников, подходящих под `filterTree` определения атрибута (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    if (!this.prisma) return 0;
    const parts: Prisma.Sql[] = [];
    if (!filterTreeHasField(ctx.filterTree, 'status')) {
      parts.push(Prisma.sql`u.status = 'active'`);
    }
    if (ctx.filterTree) {
      parts.push(
        filterTreeSql(
          ctx.filterTree,
          userFilterSqlSpec(ctx.defs),
          ctx.resolvedActors,
          ctx.now ?? new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    const where = parts.length > 0 ? Prisma.join(parts, ' AND ') : Prisma.sql`true`;
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ count: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS count FROM users u WHERE ${where}`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Подмножество `userIds`, удовлетворяющих `filterTree` (#1749). */
  async filterMatchingIds(
    userIds: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (userIds.length === 0 || !this.prisma) return new Set();
    const parts: Prisma.Sql[] = [
      Prisma.sql`u.id = ANY(${[...new Set(userIds)]}::uuid[])`,
      filterTreeSql(
        ctx.filterTree,
        userFilterSqlSpec(ctx.defs),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      ),
    ];
    if (!filterTreeHasField(ctx.filterTree, 'status')) {
      parts.push(Prisma.sql`u.status = 'active'`);
    }
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT u.id FROM users u WHERE ${where}`,
    );
    return new Set(rows.map((r) => r.id));
  }
}
