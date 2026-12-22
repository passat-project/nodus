import { Inject, Injectable, Optional } from '@nestjs/common';
import { Permission, type FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import {
  filterTreeHasCustomField,
  filterTreeHasField,
  type FilterTreeEvalContext,
} from '../../../core/ports/filter-tree-eval.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  countValues(fieldId: string): Promise<number> {
    return this.users.countCustomFieldValues(fieldId);
  }

  /** Число карточек сотрудников с > 1 значением в массиве атрибута (#1748). */
  countMultiValues(fieldId: string, tx?: TransactionClient): Promise<number> {
    return this.users.countCustomFieldMultiValues(fieldId, tx);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в карточках сотрудников при сужении `multiple` (#1748). */
  normalizeSingleValues(fieldId: string, tx?: TransactionClient): Promise<void> {
    return this.users.normalizeCustomFieldSingleValues(fieldId, tx);
  }

  /** Скрытые секретные проекты актёра для маскирования `cf.*` типа `project` (#1749). */
  private async hiddenProjectsFor(ctx: FilterTreeEvalContext): Promise<readonly string[]> {
    if (!this.projects || !filterTreeHasCustomField(ctx.filterTree)) return [];
    const scope = await this.projects.freshViewScopeFor(ctx.actor);
    return scope.hiddenProjectIds;
  }

  /** Число сотрудников, подходящих под `filterTree` определения атрибута (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    if (!this.prisma || !ctx.actor.permissions.includes(Permission.DIRECTORY_READ)) return 0;
    const hiddenProjectIds = await this.hiddenProjectsFor(ctx);
    const parts: Prisma.Sql[] = [];
    if (!filterTreeHasField(ctx.filterTree, 'status')) {
      parts.push(Prisma.sql`u.status = 'active'`);
    }
    if (ctx.filterTree) {
      parts.push(
        filterTreeSql(
          ctx.filterTree,
          userFilterSqlSpec(ctx.defs, hiddenProjectIds),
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
    if (
      userIds.length === 0 ||
      !this.prisma ||
      !ctx.actor.permissions.includes(Permission.DIRECTORY_READ)
    ) {
      return new Set();
    }
    const hiddenProjectIds = await this.hiddenProjectsFor(ctx);
    const parts: Prisma.Sql[] = [
      Prisma.sql`u.id = ANY(${[...new Set(userIds)]}::uuid[])`,
      filterTreeSql(
        ctx.filterTree,
        userFilterSqlSpec(ctx.defs, hiddenProjectIds),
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
