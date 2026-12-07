import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

export interface LetterCounterBuckets {
  newIncoming: number;
  incomingActionRequired: number;
  outgoingActionRequired: number;
}

interface CounterRow {
  new_incoming: number;
  incoming_action_required: number;
  outgoing_action_required: number;
}

/**
 * Репозиторий агрегатных счётчиков писем (#465): выполняет единый SQL-запрос
 * `COUNT(*) FILTER (WHERE ...)` по таблице `letters`, соблюдая repository pattern
 * (PrismaService используется только в `*.repository.ts`).
 */
@Injectable()
export class LetterCountersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает три счётчика раздела «Корреспонденция» одним обращением к БД. */
  async countBuckets(
    newCond: Prisma.Sql,
    incomingCond: Prisma.Sql,
    outgoingCond: Prisma.Sql,
  ): Promise<LetterCounterBuckets> {
    // PERF-05: отсекаем закрытые/нерелевантные письма в WHERE (BitmapOr по индексам
    // `letter_action_holders` и `registered_at IS NULL`), избегая полного скана `letters`.
    const rows = await this.prisma.$queryRaw<CounterRow[]>`
      SELECT
        COUNT(*) FILTER (WHERE ${newCond})::int AS new_incoming,
        COUNT(*) FILTER (WHERE ${incomingCond})::int AS incoming_action_required,
        COUNT(*) FILTER (WHERE ${outgoingCond})::int AS outgoing_action_required
      FROM letters l
      WHERE l.deleted_at IS NULL
        AND ((${newCond}) OR (${incomingCond}) OR (${outgoingCond}))
    `;
    const row = rows[0];
    return {
      newIncoming: Number(row?.new_incoming ?? 0),
      incomingActionRequired: Number(row?.incoming_action_required ?? 0),
      outgoingActionRequired: Number(row?.outgoing_action_required ?? 0),
    };
  }
}
