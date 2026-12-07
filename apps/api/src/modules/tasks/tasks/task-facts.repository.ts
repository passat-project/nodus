import { Injectable } from '@nestjs/common';
import { statesOfPhase, type CustomFieldValues } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { TaskGateFacts } from './task-write.types.js';

/**
 * Факты строки задачи для движка и кастомных атрибутов (#380, #431):
 * гейты маршрута, текущие значения атрибутов под замком строки и уборка
 * значений удалённого определения. Вынесено из `TasksRepository`, чтобы
 * основной репозиторий оставался в пределах лимита строк: здесь только
 * чтения-снимки и одна служебная запись.
 */
@Injectable()
export class TaskFactsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async gateFacts(taskId: string, tx: TransactionClient): Promise<TaskGateFacts> {
    const children = (phase: 'open' | 'review') =>
      tx.task.count({
        where: { parentId: taskId, deletedAt: null, systemState: { in: statesOfPhase(phase) } },
      });
    const [task, openSubtasks, reviewSubtasks, result] = await Promise.all([
      tx.task.findUniqueOrThrow({ where: { id: taskId } }),
      children('open'),
      children('review'),
      tx.taskResult.findFirst({
        where: { taskId },
        orderBy: { createdAt: 'desc' },
        select: { text: true, messageIds: true, attachmentIds: true },
      }),
    ]);
    return {
      stageId: task.stageId,
      acceptRequired: task.acceptRequired,
      creatorIsAssignee: task.creatorId === task.assigneeId,
      openSubtasks,
      reviewSubtasks,
      checklistDone: task.checklistDone,
      checklistTotal: task.checklistTotal,
      spentMinutes: task.spentMinutes,
      description: task.description,
      deadline: task.deadline,
      assigneeId: task.assigneeId,
      plannedMinutes: task.plannedMinutes,
      hasResult: Boolean(result?.text.trim()),
      customFields: (task.customFields ?? {}) as Record<string, unknown>,
      // Файлы итога — вложения сообщений ревизии (#380); считает порт чата
      // (задача чужих таблиц не читает — I3/I6). Выбранные файлы (#965)
      // уточняют набор: пусто — все вложения сообщений.
      resultMessageIds: Array.isArray(result?.messageIds) ? (result.messageIds as string[]) : [],
      resultAttachmentIds: Array.isArray(result?.attachmentIds)
        ? (result.attachmentIds as string[])
        : [],
    };
  }

  /**
   * Батч-чтение фактов гейтов для пачки уже загруженных задач (PERF-01):
   * 2 SQL-запроса на всю страницу вместо 4×N (подзадачи через `groupBy` и
   * последние ревизии `task_results` через `DISTINCT ON`).
   */
  async gateFactsBatch(
    tasks: readonly {
      id: string;
      stageId: string;
      acceptRequired: boolean;
      creatorId: string;
      assigneeId: string | null;
      checklistDone: number;
      checklistTotal: number;
      spentMinutes: number;
      description: string;
      deadline: Date | null;
      plannedMinutes: number | null;
      customFields: unknown;
    }[],
    tx: TransactionClient,
  ): Promise<Map<string, TaskGateFacts>> {
    const map = new Map<string, TaskGateFacts>();
    if (tasks.length === 0) return map;
    const ids = tasks.map((t) => t.id);
    const openStates = new Set<string>(statesOfPhase('open'));
    const reviewStates = new Set<string>(statesOfPhase('review'));
    const relevantStates = [...openStates, ...reviewStates];

    const [subtaskRows, latestResults] = await Promise.all([
      tx.task.groupBy({
        by: ['parentId', 'systemState'],
        where: {
          parentId: { in: ids },
          deletedAt: null,
          systemState: { in: relevantStates },
        },
        _count: { _all: true },
      }),
      tx.$queryRaw<
        { task_id: string; text: string; message_ids: unknown; attachment_ids: unknown }[]
      >(Prisma.sql`
        SELECT DISTINCT ON (task_id) task_id, text, message_ids, attachment_ids
        FROM task_results
        WHERE task_id = ANY(${ids}::uuid[])
        ORDER BY task_id, created_at DESC
      `),
    ]);

    const openByParent = new Map<string, number>();
    const reviewByParent = new Map<string, number>();
    for (const row of subtaskRows) {
      if (!row.parentId) continue;
      if (openStates.has(row.systemState)) {
        openByParent.set(row.parentId, (openByParent.get(row.parentId) ?? 0) + row._count._all);
      }
      if (reviewStates.has(row.systemState)) {
        reviewByParent.set(row.parentId, (reviewByParent.get(row.parentId) ?? 0) + row._count._all);
      }
    }
    const resultByTask = new Map(latestResults.map((row) => [row.task_id, row]));

    for (const task of tasks) {
      const result = resultByTask.get(task.id);
      map.set(task.id, {
        stageId: task.stageId,
        acceptRequired: task.acceptRequired,
        creatorIsAssignee: task.creatorId === task.assigneeId,
        openSubtasks: openByParent.get(task.id) ?? 0,
        reviewSubtasks: reviewByParent.get(task.id) ?? 0,
        checklistDone: task.checklistDone,
        checklistTotal: task.checklistTotal,
        spentMinutes: task.spentMinutes,
        description: task.description,
        deadline: task.deadline,
        assigneeId: task.assigneeId,
        plannedMinutes: task.plannedMinutes,
        hasResult: Boolean(result?.text?.trim()),
        customFields: (task.customFields ?? {}) as Record<string, unknown>,
        resultMessageIds: Array.isArray(result?.message_ids)
          ? (result.message_ids as string[])
          : [],
        resultAttachmentIds: Array.isArray(result?.attachment_ids)
          ? (result.attachment_ids as string[])
          : [],
      });
    }
    return map;
  }

  /** Текущие значения кастомных атрибутов — под замком строки (#431). */
  async customFieldsOf(tx: TransactionClient, id: string): Promise<CustomFieldValues> {
    const row = await tx.task.findUniqueOrThrow({
      where: { id },
      select: { customFields: true },
    });
    return (row.customFields ?? {}) as CustomFieldValues;
  }

  /**
   * Уборка значения удалённого атрибута (#431): ключ убирается у всех задач
   * пачками по `BATCH` строк — одна транзакция на всю таблицу держала бы
   * блокировки на объёме 10⁵ задач (замечание security-гейта). Пачка ищет
   * строки подзапросом по GIN-индексу `tasks_custom_fields_gin`.
   */
  async removeCustomFieldValues(fieldId: string, batch = 500): Promise<number> {
    let removed = 0;
    for (;;) {
      const affected = await this.prisma.$executeRaw(Prisma.sql`
        UPDATE tasks SET custom_fields = custom_fields - ${fieldId}
        WHERE id IN (
          SELECT id FROM tasks WHERE custom_fields ? ${fieldId} LIMIT ${batch}::int
        )
      `);
      removed += affected;
      if (affected === 0) return removed;
    }
  }
}
