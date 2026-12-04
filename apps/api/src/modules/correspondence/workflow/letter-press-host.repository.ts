import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Чтения публикации по раундам сбора писем (#463): join `press_rounds` с
 * таблицей писем — письменная деталь категории, поэтому живёт у хоста
 * (как `task-press-host.repository.ts`), а не в репозитории движка (I3).
 * Владелец таблицы отметок — «Процессы»; здесь только чтение.
 */
@Injectable()
export class LetterPressHostRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Живые письма маршрута в указанных стадиях — старт сбора отметок после
   *  публикации маршрута (#463, как `liveIdsInStages` у задач). */
  async liveIdsInStages(workflowId: string, stageIds: readonly string[]): Promise<string[]> {
    if (stageIds.length === 0) return [];
    const rows = await this.prisma.letter.findMany({
      where: { workflowId, stageId: { in: [...stageIds] }, deletedAt: null },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Кнопки с открытыми раундами в маршруте — защита публикации (#434):
   *  менять/архивировать коллективную кнопку посреди сбора нельзя. */
  async openTransitionIdsForWorkflow(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ transition_id: string }[]>`
      SELECT DISTINCT r.transition_id
      FROM press_rounds r
      JOIN letters l ON l.id = r.entity_id
      WHERE r.entity_kind = 'letter'
        AND r.completed_at IS NULL
        AND r.cancelled_at IS NULL
        AND l.deleted_at IS NULL
        AND l.workflow_id = ${workflowId}::uuid
    `;
    return rows.map((row) => row.transition_id);
  }

  /** Письма с открытыми раундами — публикация называет их в отказе (#434, В4).
   *  `number` — порядковый номер регистрации (`reg_seq`): номер письма строка
   *  («Вх-2026/118»), а контракт порта ждёт число; 0 — письмо без номера. */
  async openRecordsForWorkflow(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<{ transitionId: string; number: number; title: string }[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<
      { transition_id: string; reg_seq: number | null; subject: string | null }[]
    >`
      SELECT DISTINCT r.transition_id, l.reg_seq, l.subject
      FROM press_rounds r
      JOIN letters l ON l.id = r.entity_id
      WHERE r.entity_kind = 'letter'
        AND r.completed_at IS NULL
        AND r.cancelled_at IS NULL
        AND l.deleted_at IS NULL
        AND l.workflow_id = ${workflowId}::uuid
      ORDER BY l.reg_seq NULLS LAST
    `;
    return rows.map((row) => ({
      transitionId: row.transition_id,
      number: row.reg_seq ?? 0,
      title: row.subject ?? '',
    }));
  }
}
