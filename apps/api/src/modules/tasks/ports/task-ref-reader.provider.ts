import { Inject, Injectable, Optional } from '@nestjs/common';
import type { FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { buildStageFlagIndex, type StageFlagIndex } from '../../../core/lists/list-ext-sql.js';
import {
  filterTreeHasField,
  type FilterTreeEvalContext,
} from '../../../core/ports/filter-tree-eval.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { ViewerResolver, visibleTasksSql, visibleTasksWhere } from '../access/task-visibility.js';
import { taskFilterSqlSpec } from '../tasks/task-filter-sql.js';
import { DECIDED_JOIN } from '../tasks/tasks-ext-sql.helper.js';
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
    @Optional() private readonly featureFlags?: FeatureFlagService,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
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

  /** Загружает индекс стадий только если `filterTree` использует `outcome` или `resultIssued` (#1749). */
  private async stageIndexFor(filterTree: FilterGroup | null): Promise<StageFlagIndex> {
    const needsStages =
      filterTreeHasField(filterTree, 'outcome') || filterTreeHasField(filterTree, 'resultIssued');
    if (!needsStages || !this.catalog) return buildStageFlagIndex([]);
    return buildStageFlagIndex(await this.catalog.liveStageFlags('task'));
  }

  /** Возвращает `DECIDED_JOIN`, если в `filterTree` используются поля решения (`decidedBy`/`decidedAt`). */
  private decidedJoinFor(filterTree: FilterGroup | null): Prisma.Sql {
    return filterTreeHasField(filterTree, 'decidedBy') ||
      filterTreeHasField(filterTree, 'decidedAt')
      ? DECIDED_JOIN
      : Prisma.empty;
  }

  /** Число видимых актёру задач, подходящих под `filterTree` определения атрибута (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    if (this.featureFlags && !(await this.featureFlags.isEnabled('tasks'))) return 0;
    const [resolved, stages] = await Promise.all([
      this.viewers.resolve(ctx.actor),
      this.stageIndexFor(ctx.filterTree),
    ]);
    const parts: Prisma.Sql[] = [visibleTasksSql(resolved, 'all')];
    if (ctx.filterTree) {
      parts.push(
        filterTreeSql(
          ctx.filterTree,
          taskFilterSqlSpec(ctx.defs, stages, resolved.hiddenProjectIds),
          ctx.resolvedActors,
          ctx.now ?? new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    const decidedJoin = this.decidedJoinFor(ctx.filterTree);
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ count: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS count FROM tasks t ${decidedJoin} WHERE ${where}`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Подмножество переданных `taskIds`, видимых актёру и удовлетворяющих `filterTree` (#1749). */
  async filterMatchingIds(
    taskIds: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (taskIds.length === 0) return new Set();
    if (this.featureFlags && !(await this.featureFlags.isEnabled('tasks'))) return new Set();
    const [resolved, stages] = await Promise.all([
      this.viewers.resolve(ctx.actor),
      this.stageIndexFor(ctx.filterTree),
    ]);
    const parts: Prisma.Sql[] = [
      Prisma.sql`t.id = ANY(${[...new Set(taskIds)]}::uuid[])`,
      visibleTasksSql(resolved, 'all'),
      filterTreeSql(
        ctx.filterTree,
        taskFilterSqlSpec(ctx.defs, stages, resolved.hiddenProjectIds),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      ),
    ];
    const decidedJoin = this.decidedJoinFor(ctx.filterTree);
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT t.id FROM tasks t ${decidedJoin} WHERE ${where}`,
    );
    return new Set(rows.map((r) => r.id));
  }
}
