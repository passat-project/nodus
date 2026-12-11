import { Injectable } from '@nestjs/common';
import type { UnreadBuckets } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

export interface LetterCounterSummary {
  newIncoming: number;
  incomingActionRequired: number;
  outgoingActionRequired: number;
  overdue: number;
  newBuckets: UnreadBuckets;
  incomingBuckets: UnreadBuckets;
  outgoingBuckets: UnreadBuckets;
}

interface CounterRow {
  new_incoming: number;
  new_important: number;
  new_normal: number;
  incoming_action: number;
  incoming_important: number;
  incoming_normal: number;
  incoming_quiet: number;
  incoming_overdue: number;
  outgoing_action: number;
  outgoing_important: number;
  outgoing_normal: number;
  outgoing_quiet: number;
}

/** Условия для единого SQL-подсчёта всех уровней счётчиков корреспонденции (#1416). */
export interface LetterCounterPredicates {
  newCond: Prisma.Sql;
  newImportantCond: Prisma.Sql;
  incomingActionCond: Prisma.Sql;
  incomingImportantCond: Prisma.Sql;
  incomingQuietCond: Prisma.Sql;
  incomingOverdueCond: Prisma.Sql;
  outgoingActionCond: Prisma.Sql;
  outgoingImportantCond: Prisma.Sql;
  outgoingQuietCond: Prisma.Sql;
}

function bucketsOf(important: number, normal: number, quiet: number): UnreadBuckets {
  return {
    urgent: 0,
    important: Number(important ?? 0),
    normal: Number(normal ?? 0),
    quiet: Number(quiet ?? 0),
  };
}

/**
 * Репозиторий агрегатных счётчиков писем (#465, #1416): выполняет единый
 * SQL-запрос `COUNT(*) FILTER (WHERE ...)` по таблице `letters`, соблюдая
 * repository pattern (PrismaService используется только в `*.repository.ts`).
 */
@Injectable()
export class LetterCountersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает все счётчики и 4-уровневые бакеты «Корреспонденции» одним запросом. */
  async countSummary(p: LetterCounterPredicates): Promise<LetterCounterSummary> {
    const rows = await this.prisma.$queryRaw<CounterRow[]>`
      SELECT
        COUNT(*) FILTER (WHERE ${p.newCond})::int AS new_incoming,
        COUNT(*) FILTER (WHERE ${p.newImportantCond})::int AS new_important,
        COUNT(*) FILTER (WHERE (${p.newCond}) AND NOT (${p.newImportantCond}))::int AS new_normal,
        COUNT(*) FILTER (WHERE ${p.incomingActionCond})::int AS incoming_action,
        COUNT(*) FILTER (WHERE ${p.incomingImportantCond})::int AS incoming_important,
        COUNT(*) FILTER (WHERE (${p.incomingActionCond}) AND NOT (${p.incomingImportantCond}))::int AS incoming_normal,
        COUNT(*) FILTER (WHERE ${p.incomingQuietCond})::int AS incoming_quiet,
        COUNT(*) FILTER (WHERE ${p.incomingOverdueCond})::int AS incoming_overdue,
        COUNT(*) FILTER (WHERE ${p.outgoingActionCond})::int AS outgoing_action,
        COUNT(*) FILTER (WHERE ${p.outgoingImportantCond})::int AS outgoing_important,
        COUNT(*) FILTER (WHERE (${p.outgoingActionCond}) AND NOT (${p.outgoingImportantCond}))::int AS outgoing_normal,
        COUNT(*) FILTER (WHERE ${p.outgoingQuietCond})::int AS outgoing_quiet
      FROM letters l
      WHERE l.deleted_at IS NULL
        AND (
          (${p.newCond})
          OR (${p.incomingActionCond})
          OR (${p.incomingImportantCond})
          OR (${p.incomingQuietCond})
          OR (${p.outgoingActionCond})
          OR (${p.outgoingImportantCond})
          OR (${p.outgoingQuietCond})
        )
    `;
    const row = rows[0];
    return {
      newIncoming: Number(row?.new_incoming ?? 0),
      incomingActionRequired: Number(row?.incoming_action ?? 0),
      outgoingActionRequired: Number(row?.outgoing_action ?? 0),
      overdue: Number(row?.incoming_overdue ?? 0),
      newBuckets: bucketsOf(row?.new_important ?? 0, row?.new_normal ?? 0, 0),
      incomingBuckets: bucketsOf(
        row?.incoming_important ?? 0,
        row?.incoming_normal ?? 0,
        row?.incoming_quiet ?? 0,
      ),
      outgoingBuckets: bucketsOf(
        row?.outgoing_important ?? 0,
        row?.outgoing_normal ?? 0,
        row?.outgoing_quiet ?? 0,
      ),
    };
  }
}
