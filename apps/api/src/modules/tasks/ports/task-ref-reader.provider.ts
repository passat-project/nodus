import { Injectable } from '@nestjs/common';
import type { FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { buildStageFlagIndex } from '../../../core/lists/list-ext-sql.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import { ViewerResolver, visibleTasksSql, visibleTasksWhere } from '../access/task-visibility.js';
import { taskFilterSqlSpec } from '../tasks/task-filter-sql.js';
import { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import type { TaskRefInfo, TaskRefReader, TaskRefViewer } from './task-ref-reader.port.js';

/**
 * Реализация read-порта задач для ссылок атрибутов (Р5 #631): видимость —
 * та же функция, что у списка задач (участие + конфиденциальность + надзор);
 * наружу только интерфейс порта, таблицы задач читает модуль tasks.
 */
@Injectable()
export class TaskRefReaderProvider implements TaskRefReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reads: TasksQueryRepository,
    private readonly viewers: ViewerResolver,
  ) {}

  async refs(taskIds: readonly string[], tx?: TransactionClient): Promise<TaskRefInfo[]> {
    if (taskIds.length === 0) return [];
    const rows = await (tx ?? this.prisma).task.findMany({
      where: { id: { in: [...taskIds] } },
      select: {
        id: true,
        number: true,
        title: true,
        deletedAt: true,
        projectId: true,
        nodeId: true,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      name: row.title,
      deleted: row.deletedAt !== null,
      projectId: row.projectId,
      nodeId: row.nodeId,
    }));
  }

  async visibleFor(taskId: string, viewer: TaskRefViewer): Promise<boolean> {
    return (await this.visibleForMany([taskId], viewer)).has(taskId);
  }

  async visibleForMany(
    taskIds: readonly string[],
    viewer: TaskRefViewer,
    opts: { includeDeleted?: boolean } = {},
  ): Promise<ReadonlySet<string>> {
    if (taskIds.length === 0) return new Set();
    const resolved = await this.viewers.resolve(viewer);
    const where = visibleTasksWhere(resolved, 'all', opts);
    const ids = await this.reads.visibleIds([...new Set(taskIds)], where);
    return new Set(ids);
  }

  /** Число видимых актёру задач, подходящих под `filterTree` определения атрибута (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    const resolved = await this.viewers.resolve(ctx.actor);
    const parts: Prisma.Sql[] = [visibleTasksSql(resolved, 'all')];
    if (ctx.filterTree) {
      parts.push(
        filterTreeSql(
          ctx.filterTree,
          taskFilterSqlSpec(ctx.defs, buildStageFlagIndex([])),
          ctx.resolvedActors,
          ctx.now ?? new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ count: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS count FROM tasks t WHERE ${where}`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Подмножество переданных `taskIds`, видимых актёру и удовлетворяющих `filterTree` (#1749). */
  async filterMatchingIds(
    taskIds: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (taskIds.length === 0) return new Set();
    const resolved = await this.viewers.resolve(ctx.actor);
    const parts: Prisma.Sql[] = [
      Prisma.sql`t.id = ANY(${[...new Set(taskIds)]}::uuid[])`,
      visibleTasksSql(resolved, 'all'),
      filterTreeSql(
        ctx.filterTree,
        taskFilterSqlSpec(ctx.defs, buildStageFlagIndex([])),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      ),
    ];
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT t.id FROM tasks t WHERE ${where}`,
    );
    return new Set(rows.map((r) => r.id));
  }
}
