import { Injectable } from '@nestjs/common';
import type { AbsenceHistoryAction } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AbsenceRecord } from './absences.repository.js';

export interface AbsenceHistoryRow {
  id: string;
  absenceId: string;
  userId: string;
  actorId: string | null;
  action: AbsenceHistoryAction;
  before: unknown;
  after: unknown;
  createdAt: Date;
}

/** Снимок записи для журнала: всё, что может измениться (комментарий, заместитель и причина отказа). */
export function historySnapshot(record: AbsenceRecord): Prisma.InputJsonObject {
  return {
    type: record.type,
    status: record.status,
    startDate: record.startDate,
    endDate: record.endDate,
    startTime: record.startTime,
    endTime: record.endTime,
    comment: record.comment,
    substituteId: record.substituteId,
    decisionComment: record.decisionComment,
  };
}

/** Единственная точка доступа к `absence_history` (append-only, patterns.md). */
@Injectable()
export class AbsenceHistoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async append(
    entry: {
      absenceId: string;
      userId: string;
      actorId: string | null;
      action: AbsenceHistoryAction;
      before?: AbsenceRecord;
      after?: AbsenceRecord;
    },
    tx: TransactionClient,
  ): Promise<void> {
    await tx.absenceHistory.create({
      data: {
        absenceId: entry.absenceId,
        userId: entry.userId,
        actorId: entry.actorId,
        action: entry.action,
        before: entry.before ? historySnapshot(entry.before) : undefined,
        after: entry.after ? historySnapshot(entry.after) : undefined,
      },
    });
  }

  /** Свежие сверху; `userIds` — ограничение видимости зрителя (не кадры). */
  async list(params: {
    from: Date;
    to: Date;
    userId?: string;
    userIds?: readonly string[];
    action?: AbsenceHistoryAction;
    limit: number;
  }): Promise<AbsenceHistoryRow[]> {
    // Явный выбор фильтра сотрудника исключает случайную перезапись ключа `userId`.
    const userFilter = params.userId
      ? { userId: params.userId }
      : params.userIds
        ? { userId: { in: [...params.userIds] } }
        : {};
    const rows = await this.prisma.absenceHistory.findMany({
      where: {
        createdAt: { gte: params.from, lte: params.to },
        ...userFilter,
        ...(params.action ? { action: params.action } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: params.limit,
    });
    return rows.map((row) => ({ ...row, action: row.action as AbsenceHistoryAction }));
  }
}
