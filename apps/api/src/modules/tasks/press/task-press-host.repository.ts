import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Чтения публикации по раундам сбора задач (#434, #463): join `press_rounds`
 * с таблицей задач — задачная деталь, поэтому живёт у хоста категории, а не
 * в репозитории движка (I3). Владелец таблицы отметок — «Процессы»; здесь
 * только чтение.
 */
@Injectable()
export class TaskPressHostRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Кнопки с открытыми раундами в маршруте — защита публикации (#434):
   *  менять/архивировать коллективную кнопку посреди сбора нельзя. */
  async openTransitionIdsForWorkflow(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ transition_id: string }[]>`
      SELECT DISTINCT r.transition_id
      FROM press_rounds r
      JOIN tasks t ON t.id = r.entity_id
      WHERE r.entity_kind = 'task'
        AND r.completed_at IS NULL
        AND r.cancelled_at IS NULL
        AND t.deleted_at IS NULL
        AND t.workflow_id = ${workflowId}::uuid
    `;
    return rows.map((row) => row.transition_id);
  }

  /** Задачи с открытыми раундами — публикация называет их в отказе (#434, В4). */
  async openRecordsForWorkflow(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<{ transitionId: string; number: number; title: string }[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<
      { transition_id: string; number: number; title: string }[]
    >`
      SELECT DISTINCT r.transition_id, t.number, t.title
      FROM press_rounds r
      JOIN tasks t ON t.id = r.entity_id
      WHERE r.entity_kind = 'task'
        AND r.completed_at IS NULL
        AND r.cancelled_at IS NULL
        AND t.deleted_at IS NULL
        AND t.workflow_id = ${workflowId}::uuid
      ORDER BY t.number
    `;
    return rows.map((row) => ({
      transitionId: row.transition_id,
      number: row.number,
      title: row.title,
    }));
  }
}
