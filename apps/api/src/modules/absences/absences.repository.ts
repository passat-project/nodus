import { Injectable } from '@nestjs/common';
import {
  absenceStatusSchema,
  absenceTypeSchema,
  type AbsenceStatus,
  type AbsenceType,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

const absenceSelect = {
  id: true,
  userId: true,
  type: true,
  status: true,
  startDate: true,
  startTime: true,
  endTime: true,
  endDate: true,
  comment: true,
  substituteId: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} as const;

type AbsenceRow = Prisma.AbsenceGetPayload<{ select: typeof absenceSelect }>;

/** Отсутствие на языке модуля: даты — календарные дни `YYYY-MM-DD`. */
export interface AbsenceRecord {
  id: string;
  userId: string;
  type: AbsenceType;
  status: AbsenceStatus;
  startDate: string;
  startTime: string | null;
  endTime: string | null;
  endDate: string | null;
  comment: string | null;
  substituteId: string | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AbsenceWriteData {
  userId: string;
  type: AbsenceType;
  status: AbsenceStatus;
  startDate: string;
  startTime: string | null;
  endTime: string | null;
  endDate: string | null;
  comment: string | null;
  substituteId: string | null;
  createdById: string | null;
}

export type AbsencePatch = Partial<Omit<AbsenceWriteData, 'userId' | 'createdById'>>;

/** Колонка DATE ↔ календарный день: полночь UTC, без сдвига поясом. */
const toDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const toDay = (date: Date): string => date.toISOString().slice(0, 10);

/** Терпимое чтение: неизвестная причина или статус (ручная правка БД,
 *  откат версии) читаются как «Другое» / «оформлено», а не роняют график. */
function toRecord(row: AbsenceRow): AbsenceRecord {
  const type = absenceTypeSchema.safeParse(row.type);
  const status = absenceStatusSchema.safeParse(row.status);
  return {
    ...row,
    type: type.success ? type.data : 'other',
    status: status.success ? status.data : 'confirmed',
    startDate: toDay(row.startDate),
    startTime: row.startTime,
    endTime: row.endTime,
    endDate: row.endDate ? toDay(row.endDate) : null,
  };
}

function toColumns(patch: AbsencePatch): Prisma.AbsenceUncheckedUpdateInput {
  const { startDate, endDate, startTime, endTime, ...rest } = patch;
  return {
    ...rest,
    ...(startDate !== undefined ? { startDate: toDate(startDate) } : {}),
    ...(endDate !== undefined ? { endDate: endDate === null ? null : toDate(endDate) } : {}),
    ...(startTime !== undefined ? { startTime } : {}),
    ...(endTime !== undefined ? { endTime } : {}),
  };
}

/** Единственная точка доступа к таблице `absences` (patterns.md). */
@Injectable()
export class AbsencesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Отсутствия, задевающие окно `[from, to]`; открытый период — до бесконечности. */
  async findWindow(
    from: string,
    to: string,
    filter: {
      userId?: string;
      userIds?: readonly string[];
      type?: AbsenceType;
      status?: AbsenceStatus;
    } = {},
    tx?: TransactionClient,
  ): Promise<AbsenceRecord[]> {
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        startDate: { lte: toDate(to) },
        OR: [{ endDate: null }, { endDate: { gte: toDate(from) } }],
        ...(filter.userId ? { userId: filter.userId } : {}),
        ...(filter.userIds ? { userId: { in: [...filter.userIds] } } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.type ? { type: filter.type } : {}),
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      select: absenceSelect,
    });
    return rows.map(toRecord);
  }

  async findById(id: string, tx?: TransactionClient): Promise<AbsenceRecord | null> {
    const row = await (tx ?? this.prisma).absence.findUnique({
      where: { id },
      select: absenceSelect,
    });
    return row ? toRecord(row) : null;
  }

  /** Отсутствие сотрудника без даты окончания (не больше одного). */
  async findOpenEnded(userId: string, tx?: TransactionClient): Promise<AbsenceRecord | null> {
    const row = await (tx ?? this.prisma).absence.findFirst({
      where: { userId, endDate: null },
      select: absenceSelect,
    });
    return row ? toRecord(row) : null;
  }

  async create(data: AbsenceWriteData, tx: TransactionClient): Promise<AbsenceRecord> {
    const row = await tx.absence.create({
      data: {
        ...data,
        startDate: toDate(data.startDate),
        startTime: data.startTime ?? null,
        endTime: data.endTime ?? null,
        endDate: data.endDate === null ? null : toDate(data.endDate),
      },
      select: absenceSelect,
    });
    return toRecord(row);
  }

  async update(id: string, patch: AbsencePatch, tx: TransactionClient): Promise<AbsenceRecord> {
    const row = await tx.absence.update({
      where: { id },
      data: toColumns(patch),
      select: absenceSelect,
    });
    return toRecord(row);
  }

  async delete(id: string, tx: TransactionClient): Promise<void> {
    await tx.absence.delete({ where: { id } });
  }

  /** Сериализует правки отсутствий одного сотрудника: больничный, сдвигающий
   *  отпуск, читает и пишет несколько записей — параллельная правка того же
   *  отпуска ждёт конца транзакции (advisory-лок, как у дерева подразделений). */
  async lockUser(tx: TransactionClient, userId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nodus:absences:${userId}`}))`;
  }
}
