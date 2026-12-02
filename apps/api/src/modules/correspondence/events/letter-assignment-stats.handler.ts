import { Inject, Injectable } from '@nestjs/common';
import { TASK_EVENTS, type DomainEvent } from '@nodus/contracts';
import { z } from 'zod';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { LettersRepository } from '../letters/letters.repository.js';

const taskEventSchema = z.object({ taskId: z.uuid() });

/**
 * Проекция колонок «Поручения» и «Часы» письма (#465):
 * при создании, смене стадии, удалении поручения или списании времени (включая
 * подзадачи поручения) пересчитывает `assignments_total`, `assignments_closed`
 * и `assignments_spent_minutes` на строке письма через read-порт `TASK_ORIGIN_READER`
 * (I3: модуль писем не трогает таблицы задач).
 */
@Injectable()
export class LetterAssignmentStatsHandler {
  static readonly eventTypes = [
    TASK_EVENTS.CREATED,
    TASK_EVENTS.STAGE_CHANGED,
    TASK_EVENTS.DELETED,
    TASK_EVENTS.TIME_LOGGED,
    TASK_EVENTS.TIMER_STOPPED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly letters: LettersRepository,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.origins.rootLetterOriginOf || !this.origins.statsForSource) return;
    const parsed = taskEventSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const letterId = await this.origins.rootLetterOriginOf(parsed.data.taskId);
    if (!letterId) return;

    await this.txRunner.run(async (tx) => {
      await this.letters.lock(tx, letterId);
      const letter = await this.letters.findDetailById(letterId, tx);
      if (!letter || letter.deletedAt !== null) return;
      const stats = await this.origins.statsForSource!({ kind: 'letter', id: letterId }, tx);
      if (
        letter.assignmentsTotal === stats.total &&
        letter.assignmentsClosed === stats.closed &&
        letter.assignmentsSpentMinutes === stats.spentMinutes
      ) {
        return;
      }
      await this.letters.update(tx, letterId, {
        assignmentsTotal: stats.total,
        assignmentsClosed: stats.closed,
        assignmentsSpentMinutes: stats.spentMinutes,
      });
    });
  }
}
