import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CALENDAR_EVENTS, type DomainEvent } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import { TaskFormulaRecalcQueue } from './task-formula-recalc.queue.js';

/** Размер пачки задач на одну транзакцию фонового пересчёта. */
const TASK_BATCH = 25;

/**
 * Фоновый пересчёт формул задач при изменении производственного календаря компании (#2061):
 * пересчитывает только те типы и собственные ячейки задач, у которых в зависимостях
 * присутствует функция `ВЫХОДНОЙ(...)` (`dep_key = 'work_calendar'`), без нагрузки на HTTP.
 */
@Injectable()
export class TaskWorkCalendarFormulaHandler {
  static readonly eventType = CALENDAR_EVENTS.WORK_CALENDAR_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskWorkCalendarFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Партионно материализует привязки и пересчитывает собственные ячейки с `ВЫХОДНОЙ(...)`. */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const actorId = event.actorId ?? null;
    if (this.cells.bindingTargetsForChange) {
      const targets = await this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        sourceKind: 'work_calendar',
      });
      if (targets.length > 0) {
        await this.materializeTasksByTypes(
          targets.map((t) => t.targetId),
          actorId,
        );
      }
    }

    const ownCells = (await this.cells.dependentCellsByDepKey('work_calendar')).filter(
      (cell) => cell.hostKind === 'task',
    );
    const hosts = [...new Set(ownCells.map((cell) => cell.hostId))].sort();
    if (hosts.length === 0) return;

    this.logger.debug(
      { hosts: hosts.length },
      'Пересчёт формул задач после обновления производственного календаря',
    );
    const runBatch =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    for (let index = 0; index < hosts.length; index += TASK_BATCH) {
      const batch = hosts.slice(index, index + TASK_BATCH);
      await runBatch(async (tx) => {
        for (const hostId of batch) {
          await this.formulas.recalcCells(tx, actorId, hostId, [], 1);
        }
      });
    }
  }

  /** Партионная материализация формул привязки для живых задач указанных типов. */
  private async materializeTasksByTypes(
    typeIds: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (typeIds.length === 0 || typeof this.txRunner.read !== 'function') return;
    const runBatch =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    let afterId: string | undefined;
    while (true) {
      const batch = await this.txRunner.read((tx) =>
        tx.task.findMany({
          where: {
            deletedAt: null,
            typeId: { in: [...typeIds] },
            ...(afterId ? { id: { gt: afterId } } : {}),
          },
          select: { id: true, typeId: true },
          orderBy: { id: 'asc' },
          take: TASK_BATCH,
        }),
      );
      if (batch.length === 0) break;
      await runBatch(async (tx) => {
        for (const row of batch) {
          await this.formulas.materializeBindings(tx, actorId, row.id, { placeId: row.typeId });
        }
      });
      if (batch.length < TASK_BATCH) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }
}
