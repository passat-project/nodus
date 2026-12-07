import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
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

  async hiddenTaskIdsFor(viewer: TaskRefViewer): Promise<string[]> {
    const resolved = await this.viewers.resolve(viewer);
    const restrictedTypes = resolved.restrictedTypeIds ?? [];
    const hiddenProjects = resolved.hiddenProjectIds ?? [];
    // Отбираем потенциально скрытые задачи без фильтра `deletedAt: null`:
    // конфиденциальные, ограниченные по типу, личные без проекта, из скрытых проектов и удалённые.
    const candidates = await this.prisma.task.findMany({
      where: {
        OR: [
          { confidential: true },
          { projectId: null },
          { deletedAt: { not: null } },
          ...(hiddenProjects.length > 0 ? [{ projectId: { in: [...hiddenProjects] } }] : []),
          ...(restrictedTypes.length > 0 ? [{ typeId: { in: [...restrictedTypes] } }] : []),
        ],
      },
      select: { id: true },
    });
    if (candidates.length === 0) return [];
    const candidateIds = candidates.map((c) => c.id);
    const where = visibleTasksWhere(resolved, 'all');
    const visible = new Set(await this.reads.visibleIds(candidateIds, where));
    return candidateIds.filter((id) => !visible.has(id));
  }
}
