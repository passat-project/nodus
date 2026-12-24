import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { extractDirectResultFileIds } from './result-files.helper.js';

/** Курсор пагинации итогов задачи (`createdAt DESC, id DESC`). */
export interface TaskResultCursor {
  createdAt: Date;
  id: string;
}

/** Ревизии результата задачи (`task_results`, живые строки с `deletedAt: null`; текущий — последний). */
@Injectable()
export class ResultsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Курсорная страница живых итогов задачи (новые сверху, `take: limit + 1`). */
  listPage(taskId: string, opts: { cursor?: TaskResultCursor; limit: number }) {
    const cursorWhere: Prisma.TaskResultWhereInput = opts.cursor
      ? {
          OR: [
            { createdAt: { lt: opts.cursor.createdAt } },
            { createdAt: opts.cursor.createdAt, id: { lt: opts.cursor.id } },
          ],
        }
      : {};
    return this.prisma.taskResult.findMany({
      where: { taskId, deletedAt: null, ...cursorWhere },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: opts.limit + 1,
    });
  }

  /** Общее количество живых итогов задачи (`TaskDetail.resultsCount`, #1848). */
  countByTask(taskId: string, tx?: TransactionClient): Promise<number> {
    return this.client(tx).taskResult.count({
      where: { taskId, deletedAt: null },
    });
  }

  /** Текущий результат (последний живой итог) или null. */
  findCurrent(taskId: string, tx?: TransactionClient) {
    return this.client(tx).taskResult.findFirst({
      where: { taskId, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  /** Последний живой итог конкретного автора в задаче (для синхронизации отметки сбора #965). */
  findCurrentByAuthor(taskId: string, authorId: string, tx?: TransactionClient) {
    return this.client(tx).taskResult.findFirst({
      where: { taskId, authorId, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  /** Один живой итог строго в рамках указанной задачи (защита от IDOR). */
  findById(taskId: string, resultId: string, tx?: TransactionClient) {
    return this.client(tx).taskResult.findFirst({
      where: { id: resultId, taskId, deletedAt: null },
    });
  }

  /** Создаёт новую запись итога задачи. */
  create(
    tx: TransactionClient,
    data: {
      taskId: string;
      text: string;
      messageIds: string[];
      attachmentIds: string[];
      fileIds?: string[];
      authorId: string;
    },
  ) {
    return tx.taskResult.create({
      data: {
        taskId: data.taskId,
        text: data.text,
        authorId: data.authorId,
        messageIds: data.messageIds as Prisma.InputJsonValue,
        attachmentIds: data.attachmentIds as Prisma.InputJsonValue,
        fileIds: (data.fileIds ?? []) as Prisma.InputJsonValue,
      },
    });
  }

  /** Обновляет существующий живой итог (текст, прямые файлы, выбранные вложения). */
  update(
    tx: TransactionClient,
    resultId: string,
    data: {
      text?: string;
      fileIds?: string[];
      attachmentIds?: string[];
    },
  ) {
    return tx.taskResult.update({
      where: { id: resultId },
      data: {
        ...(data.text !== undefined ? { text: data.text } : {}),
        ...(data.fileIds !== undefined ? { fileIds: data.fileIds as Prisma.InputJsonValue } : {}),
        ...(data.attachmentIds !== undefined
          ? { attachmentIds: data.attachmentIds as Prisma.InputJsonValue }
          : {}),
        updatedAt: new Date(),
      },
    });
  }

  /** Мягко удаляет итог задачи (`deleted_at = now`). */
  softDelete(tx: TransactionClient, resultId: string) {
    return tx.taskResult.update({
      where: { id: resultId },
      data: { deletedAt: new Date() },
    });
  }

  /** Все `fileIds`, на которые ссылаются живые итоги задачи (включая мигрированные Bitrix24 в `attachmentIds`). */
  async findReferencedFileIds(
    taskId: string,
    tx?: TransactionClient,
    excludeResultId?: string,
  ): Promise<Set<string>> {
    const rows = await this.client(tx).taskResult.findMany({
      where: {
        taskId,
        deletedAt: null,
        ...(excludeResultId ? { id: { not: excludeResultId } } : {}),
      },
      select: { fileIds: true, messageIds: true, attachmentIds: true },
    });
    const set = new Set<string>();
    for (const row of rows) {
      for (const id of extractDirectResultFileIds(row)) {
        set.add(id);
      }
    }
    return set;
  }
}
