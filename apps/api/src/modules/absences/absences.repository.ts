import { Injectable } from '@nestjs/common';
import {
  absenceSeenTierSchema,
  absenceStatusSchema,
  absenceTypeSchema,
  type AbsenceSeenTier,
  type AbsenceStatus,
  type AbsenceType,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Набор колонок `absences`, используемый всеми выборками модуля. */
export const absenceSelect = {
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
  decisionComment: true,
  decidedById: true,
  decidedAt: true,
  employeeSeenAt: true,
  employeeSeenTier: true,
  reminderSentAt: true,
  dueReminderSentAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type AbsenceRow = Prisma.AbsenceGetPayload<{ select: typeof absenceSelect }>;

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
  decisionComment: string | null;
  decidedById: string | null;
  decidedAt: Date | null;
  employeeSeenAt: Date | null;
  employeeSeenTier: AbsenceSeenTier | null;
  reminderSentAt: Date | null;
  dueReminderSentAt: Date | null;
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
  decisionComment?: string | null;
  decidedById?: string | null;
  decidedAt?: Date | null;
  employeeSeenAt?: Date | null;
  employeeSeenTier?: AbsenceSeenTier | null;
  reminderSentAt?: Date | null;
  dueReminderSentAt?: Date | null;
}

export type AbsencePatch = Partial<Omit<AbsenceWriteData, 'userId' | 'createdById'>>;

/** Колонка DATE ↔ календарный день: полночь UTC, без сдвига поясом. */
export const toAbsenceDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
/** Дата колонки DATE → ISO-строка дня `YYYY-MM-DD`. */
export const toAbsenceDay = (date: Date): string => date.toISOString().slice(0, 10);

/** Терпимое чтение: неизвестная причина или статус (ручная правка БД,
 *  откат версии) читаются как «Другое» / «оформлено», а не роняют график. */
export function toAbsenceRecord(row: AbsenceRow): AbsenceRecord {
  const type = absenceTypeSchema.safeParse(row.type);
  const status = absenceStatusSchema.safeParse(row.status);
  const seenTier = row.employeeSeenTier
    ? absenceSeenTierSchema.safeParse(row.employeeSeenTier)
    : null;
  return {
    ...row,
    type: type.success ? type.data : 'other',
    status: status.success ? status.data : 'confirmed',
    startDate: toAbsenceDay(row.startDate),
    startTime: row.startTime,
    endTime: row.endTime,
    endDate: row.endDate ? toAbsenceDay(row.endDate) : null,
    employeeSeenTier: seenTier && seenTier.success ? seenTier.data : null,
  };
}

function toColumns(patch: AbsencePatch): Prisma.AbsenceUncheckedUpdateInput {
  const { startDate, endDate, startTime, endTime, ...rest } = patch;
  return {
    ...rest,
    ...(startDate !== undefined ? { startDate: toAbsenceDate(startDate) } : {}),
    ...(endDate !== undefined ? { endDate: endDate === null ? null : toAbsenceDate(endDate) } : {}),
    ...(startTime !== undefined ? { startTime } : {}),
    ...(endTime !== undefined ? { endTime } : {}),
  };
}

/** Базовый репозиторий записей `absences` (CRUD, окна графика, блокировка, patterns.md). */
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
      excludeStatus?: AbsenceStatus;
      /** Исключить записи уволенных/неактивных сотрудников (`user.status = 'active'`). */
      activeUsersOnly?: boolean;
      /** Конкретные сотрудники (в т.ч. уволенные), явно выбранные в фильтре графика (#1873). */
      includeUserIds?: readonly string[];
    } = {},
    tx?: TransactionClient,
  ): Promise<AbsenceRecord[]> {
    const statusWhere = filter.status
      ? { status: filter.status }
      : filter.excludeStatus
        ? { status: { not: filter.excludeStatus } }
        : {};
    const hasIncludeIds = Boolean(filter.activeUsersOnly && filter.includeUserIds?.length);
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        startDate: { lte: toAbsenceDate(to) },
        ...(hasIncludeIds
          ? {
              AND: [
                { OR: [{ endDate: null }, { endDate: { gte: toAbsenceDate(from) } }] },
                {
                  OR: [
                    { user: { status: 'active' } },
                    { userId: { in: [...filter.includeUserIds!] } },
                  ],
                },
              ],
            }
          : {
              OR: [{ endDate: null }, { endDate: { gte: toAbsenceDate(from) } }],
              ...(filter.activeUsersOnly ? { user: { status: 'active' } } : {}),
            }),
        ...(filter.userId ? { userId: filter.userId } : {}),
        ...(filter.userIds ? { userId: { in: [...filter.userIds] } } : {}),
        ...statusWhere,
        ...(filter.type ? { type: filter.type } : {}),
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      select: absenceSelect,
    });
    return rows.map(toAbsenceRecord);
  }

  async findById(id: string, tx?: TransactionClient): Promise<AbsenceRecord | null> {
    const row = await (tx ?? this.prisma).absence.findUnique({
      where: { id },
      select: absenceSelect,
    });
    return row ? toAbsenceRecord(row) : null;
  }

  /** Активное отсутствие сотрудника без даты окончания (отклонённые не блокируют новый период). */
  async findOpenEnded(userId: string, tx?: TransactionClient): Promise<AbsenceRecord | null> {
    const row = await (tx ?? this.prisma).absence.findFirst({
      where: { userId, endDate: null, status: { not: 'rejected' } },
      select: absenceSelect,
    });
    return row ? toAbsenceRecord(row) : null;
  }

  async create(data: AbsenceWriteData, tx: TransactionClient): Promise<AbsenceRecord> {
    const row = await tx.absence.create({
      data: {
        ...data,
        startDate: toAbsenceDate(data.startDate),
        startTime: data.startTime ?? null,
        endTime: data.endTime ?? null,
        endDate: data.endDate === null ? null : toAbsenceDate(data.endDate),
      },
      select: absenceSelect,
    });
    return toAbsenceRecord(row);
  }

  async update(id: string, patch: AbsencePatch, tx: TransactionClient): Promise<AbsenceRecord> {
    const row = await tx.absence.update({
      where: { id },
      data: toColumns(patch),
      select: absenceSelect,
    });
    return toAbsenceRecord(row);
  }

  async delete(id: string, tx: TransactionClient): Promise<void> {
    await tx.absence.delete({ where: { id } });
  }

  /** Сериализует правки отсутствий одного сотрудника (advisory-лок транзакции). */
  async lockUser(tx: TransactionClient, userId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nodus:absences:${userId}`}))`;
  }
}
