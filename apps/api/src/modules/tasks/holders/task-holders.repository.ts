import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Проекция держателей «Моих действий» задач (`task_action_holders`, #438, ADR-0026):
 * от кого сейчас система ждёт нажатия кнопки маршрута или отметки сбора.
 * Читают счётчик в рейке (`GET /tasks/counters`) и режим `mode=my_actions`.
 */
@Injectable()
export class TaskHoldersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Идемпотентная замена набора держателей задачи: дифф без лишних записей. */
  async replaceHolders(
    tx: TransactionClient,
    taskId: string,
    userIds: readonly string[],
  ): Promise<{ added: string[]; removed: string[] }> {
    const desired = [...new Set(userIds)];
    const desiredSet = new Set(desired);
    const existing = await tx.taskActionHolder.findMany({
      where: { taskId },
      select: { userId: true },
    });
    const current = new Set(existing.map((row) => row.userId));
    const removed = [...current].filter((userId) => !desiredSet.has(userId));
    const added = desired.filter((userId) => !current.has(userId));
    if (removed.length > 0) {
      await tx.taskActionHolder.deleteMany({
        where: { taskId, userId: { in: removed } },
      });
    }
    if (added.length > 0) {
      await tx.taskActionHolder.createMany({
        data: added.map((userId) => ({ taskId, userId })),
        skipDuplicates: true,
      });
    }
    return { added, removed };
  }

  /** Есть ли хотя бы одна строка в проекции (для стартового прогрева пустой таблицы). */
  async hasAny(): Promise<boolean> {
    const row = await this.prisma.taskActionHolder.findFirst({ select: { taskId: true } });
    return row !== null;
  }

  /** Минимальная информация о задаче для решения о пересчёте держателей и аудитории WS (#2018). */
  findTaskState(
    taskId: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; deletedAt: Date | null; creatorId: string; assigneeId: string } | null> {
    return (tx ?? this.prisma).task.findUnique({
      where: { id: taskId },
      select: { id: true, deletedAt: true, creatorId: true, assigneeId: true },
    });
  }

  /** Задачи, где сотрудник сейчас числится держателем (пересчёт при деактивации). */
  async taskIdsByUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.taskActionHolder.findMany({
      where: { userId },
      select: { taskId: true },
    });
    return rows.map((row) => row.taskId);
  }

  /** Батч-чтение держателей действий `task_action_holders` по пачке задач (CSV-экспорт, #2018). */
  async holdersByTaskIds(taskIds: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (taskIds.length === 0) return out;
    const rows = await this.prisma.taskActionHolder.findMany({
      where: { taskId: { in: [...taskIds] } },
      orderBy: { createdAt: 'asc' },
      select: { taskId: true, userId: true },
    });
    for (const row of rows) {
      const list = out.get(row.taskId);
      if (list) list.push(row.userId);
      else out.set(row.taskId, [row.userId]);
    }
    return out;
  }

  /** Пачка живых задач (для первичного прогрева пустой проекции, keyset по id). */
  liveAllPage(afterId: string | null, limit: number): Promise<{ id: string }[]> {
    return this.prisma.task.findMany({
      where: { deletedAt: null, ...(afterId ? { id: { gt: afterId } } : {}) },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  /** Пачка живых задач маршрута (после публикации маршрута, keyset по id). */
  liveByWorkflowPage(
    workflowId: string,
    afterId: string | null,
    limit: number,
  ): Promise<{ id: string }[]> {
    return this.prisma.task.findMany({
      where: { workflowId, deletedAt: null, ...(afterId ? { id: { gt: afterId } } : {}) },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  /** Пачка живых задач нескольких маршрутов (пересчёт при смене руководителей отделов). */
  liveByWorkflowsPage(
    workflowIds: readonly string[],
    afterId: string | null,
    limit: number,
  ): Promise<{ id: string }[]> {
    if (workflowIds.length === 0) return Promise.resolve([]);
    return this.prisma.task.findMany({
      where: {
        workflowId: { in: [...workflowIds] },
        deletedAt: null,
        systemState: { not: 'closed' },
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  /** Пачка живых задач проекта (при смене ролей/состава/видимости проекта). */
  liveByProjectPage(
    projectId: string,
    afterId: string | null,
    limit: number,
  ): Promise<{ id: string }[]> {
    return this.prisma.task.findMany({
      where: { projectId, deletedAt: null, ...(afterId ? { id: { gt: afterId } } : {}) },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  /** Пачка живых незакрытых задач, где указанные сотрудники — автор или ответственный. */
  liveByActorsPage(
    userIds: readonly string[],
    afterId: string | null,
    limit: number,
  ): Promise<{ id: string }[]> {
    if (userIds.length === 0) return Promise.resolve([]);
    const list = [...new Set(userIds)];
    return this.prisma.task.findMany({
      where: {
        deletedAt: null,
        systemState: { not: 'closed' },
        OR: [{ creatorId: { in: list } }, { assigneeId: { in: list } }],
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }
}
