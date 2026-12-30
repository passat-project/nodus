import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CALENDAR_EVENTS, type DomainEvent } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { LetterFormulaService } from '../letters/letter-formula.service.js';
import { LetterFormulaRecalcQueue } from './letter-formula-recalc.queue.js';
import {
  LETTER_FORMULA_HOST_BATCH,
  runLetterFormulaTx,
} from './letter-formula-registry.helpers.js';

/**
 * Фоновый пересчёт формул корреспонденции при обновлении производственного календаря (#2061):
 * затрагивает строго типы писем и собственные ячейки, использующие `ВЫХОДНОЙ(...)`.
 */
@Injectable()
export class LetterWorkCalendarFormulaHandler {
  static readonly eventType = CALENDAR_EVENTS.WORK_CALENDAR_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
  ) {
    this.logger.setContext(LetterWorkCalendarFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Партионно материализует привязки и пересчитывает собственные ячейки писем с `ВЫХОДНОЙ(...)`. */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const actorId = event.actorId ?? null;
    if (this.cells.bindingTargetsForChange) {
      const targets = await this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        sourceKind: 'work_calendar',
      });
      if (targets.length > 0) {
        await this.materializeLettersByTypes(
          targets.map((t) => t.targetId),
          actorId,
        );
      }
    }

    const ownCells = (await this.cells.dependentCellsByDepKey('work_calendar')).filter(
      (cell) => cell.hostKind === 'letter',
    );
    const hosts = [...new Set(ownCells.map((cell) => cell.hostId))].sort();
    if (hosts.length === 0) return;

    this.logger.debug(
      { hosts: hosts.length },
      'Пересчёт формул писем после обновления производственного календаря',
    );
    for (let index = 0; index < hosts.length; index += LETTER_FORMULA_HOST_BATCH) {
      const batch = hosts.slice(index, index + LETTER_FORMULA_HOST_BATCH);
      await runLetterFormulaTx(this.txRunner, async (tx) => {
        for (const hostId of batch) {
          await this.formulas.recalcCells(tx, actorId, hostId, [], 1);
        }
      });
    }
  }

  /** Партионная материализация формул привязки для живых писем указанных типов. */
  private async materializeLettersByTypes(
    typeIds: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (typeIds.length === 0 || typeof this.txRunner.read !== 'function') return;
    let afterId: string | undefined;
    while (true) {
      const batch = await this.txRunner.read((tx) =>
        tx.letter.findMany({
          where: {
            deletedAt: null,
            typeId: { in: [...typeIds] },
            ...(afterId ? { id: { gt: afterId } } : {}),
          },
          select: { id: true, typeId: true },
          orderBy: { id: 'asc' },
          take: LETTER_FORMULA_HOST_BATCH,
        }),
      );
      if (batch.length === 0) break;
      await runLetterFormulaTx(this.txRunner, async (tx) => {
        for (const row of batch) {
          await this.formulas.materializeBindings(tx, actorId, row.id, row.typeId);
        }
      });
      if (batch.length < LETTER_FORMULA_HOST_BATCH) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }
}
