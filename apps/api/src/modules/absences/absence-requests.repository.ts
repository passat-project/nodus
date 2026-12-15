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
import {
  absenceSelect,
  toAbsenceDate,
  toAbsenceDay,
  toAbsenceRecord,
  type AbsenceRecord,
} from './absences.repository.js';

/** Расширенная запись для очереди заявок с метаданными сотрудника и его отдела (#1485). */
export interface AbsenceWithEmployeeRecord extends AbsenceRecord {
  employee: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    departmentId: string | null;
    departmentName: string | null;
  };
}

/**
 * Специализированный репозиторий очередей, счётчиков, прочтения и напоминаний
 * модуля `absences` (#1485, I5: отделён от CRUD-репозитория `absences.repository.ts`).
 */
@Injectable()
export class AbsenceRequestsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Активные `planned`-заявки для расчёта счётчика «Входящие» (без уволенных и «Прогула»). */
  async findActivePlannedForInboxCounters(
    filter: { userIds?: readonly string[]; maxStartDate?: string } = {},
    tx?: TransactionClient,
  ): Promise<Pick<AbsenceRecord, 'id' | 'userId' | 'type' | 'startDate'>[]> {
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        status: 'planned',
        type: { not: 'absenteeism' },
        user: { status: 'active' },
        ...(filter.userIds ? { userId: { in: [...filter.userIds] } } : {}),
        ...(filter.maxStartDate ? { startDate: { lte: toAbsenceDate(filter.maxStartDate) } } : {}),
      },
      select: { id: true, userId: true, type: true, startDate: true },
    });
    return rows.map((row) => {
      const parsedType = absenceTypeSchema.safeParse(row.type);
      return {
        id: row.id,
        userId: row.userId,
        type: parsedType.success ? parsedType.data : 'other',
        startDate: toAbsenceDay(row.startDate),
      };
    });
  }

  /** Записи сотрудника для расчёта счётчика «Мои» (без «Прогула»). */
  async findMineForCounters(
    userId: string,
    maxPlannedStartDate: string,
    tx?: TransactionClient,
  ): Promise<Pick<AbsenceRecord, 'id' | 'type' | 'status' | 'startDate' | 'employeeSeenTier'>[]> {
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        userId,
        type: { not: 'absenteeism' },
        OR: [
          {
            status: 'rejected',
            OR: [{ employeeSeenTier: null }, { employeeSeenTier: { not: 'rejected' } }],
          },
          {
            status: 'confirmed',
            OR: [{ employeeSeenTier: null }, { employeeSeenTier: { not: 'confirmed' } }],
          },
          {
            status: 'planned',
            startDate: { lte: toAbsenceDate(maxPlannedStartDate) },
          },
        ],
      },
      select: { id: true, type: true, status: true, startDate: true, employeeSeenTier: true },
    });
    return rows.map((row) => {
      const t = absenceTypeSchema.safeParse(row.type);
      const s = absenceStatusSchema.safeParse(row.status);
      const tier = row.employeeSeenTier
        ? absenceSeenTierSchema.safeParse(row.employeeSeenTier)
        : null;
      return {
        id: row.id,
        type: t.success ? t.data : 'other',
        status: s.success ? s.data : 'confirmed',
        startDate: toAbsenceDay(row.startDate),
        employeeSeenTier: tier && tier.success ? tier.data : null,
      };
    });
  }

  /** Выборка заявок для вкладки «Входящие» (`startDate ASC, createdAt ASC, id ASC`). */
  async findInboxRequests(
    params: {
      userIds?: readonly string[];
      departmentUserIds?: readonly string[];
      noDepartmentOnly?: boolean;
      status?: AbsenceStatus;
      type?: AbsenceType;
      search?: string;
      take: number;
    },
    tx?: TransactionClient,
  ): Promise<AbsenceWithEmployeeRecord[]> {
    const searchTrim = params.search?.trim();
    const userWhere: Prisma.UserWhereInput = {
      status: 'active',
      ...(params.noDepartmentOnly ? { departmentId: null } : {}),
      ...(searchTrim
        ? {
            OR: [
              { displayName: { contains: searchTrim, mode: 'insensitive' } },
              { lastName: { contains: searchTrim, mode: 'insensitive' } },
              { firstName: { contains: searchTrim, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    let effectiveUserIds: string[] | undefined;
    if (params.userIds && params.departmentUserIds) {
      const deptSet = new Set(params.departmentUserIds);
      effectiveUserIds = params.userIds.filter((id) => deptSet.has(id));
    } else if (params.userIds) {
      effectiveUserIds = [...params.userIds];
    } else if (params.departmentUserIds) {
      effectiveUserIds = [...params.departmentUserIds];
    }
    if (effectiveUserIds && effectiveUserIds.length === 0) return [];

    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        type: params.type ? params.type : { not: 'absenteeism' },
        ...(params.status ? { status: params.status } : {}),
        ...(effectiveUserIds ? { userId: { in: effectiveUserIds } } : {}),
        user: userWhere,
      },
      orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: params.take,
      select: {
        ...absenceSelect,
        user: {
          select: {
            id: true,
            displayName: true,
            avatarUrl: true,
            departmentId: true,
            department: { select: { name: true } },
          },
        },
      },
    });
    return rows.map((row) => ({
      ...toAbsenceRecord(row),
      employee: {
        id: row.user.id,
        displayName: row.user.displayName,
        avatarUrl: row.user.avatarUrl,
        departmentId: row.user.departmentId,
        departmentName: row.user.department?.name ?? null,
      },
    }));
  }

  /** Собственные заявки сотрудника (верхний срез ≤ 500 для стабильной сортировки unread-first). */
  async findMineRequests(
    params: {
      userId: string;
      status?: AbsenceStatus;
      type?: AbsenceType;
      take: number;
    },
    tx?: TransactionClient,
  ): Promise<AbsenceWithEmployeeRecord[]> {
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        userId: params.userId,
        type: params.type ? params.type : { not: 'absenteeism' },
        ...(params.status ? { status: params.status } : {}),
      },
      orderBy: [{ updatedAt: 'desc' }, { startDate: 'asc' }, { id: 'asc' }],
      take: params.take,
      select: {
        ...absenceSelect,
        user: {
          select: {
            id: true,
            displayName: true,
            avatarUrl: true,
            departmentId: true,
            department: { select: { name: true } },
          },
        },
      },
    });
    return rows.map((row) => ({
      ...toAbsenceRecord(row),
      employee: {
        id: row.user.id,
        displayName: row.user.displayName,
        avatarUrl: row.user.avatarUrl,
        departmentId: row.user.departmentId,
        departmentName: row.user.department?.name ?? null,
      },
    }));
  }

  /** Батч-выборка активных (не `rejected`) отсутствий коллег по отделам для `departmentOverlapCount`. */
  async findDepartmentPeerAbsences(
    departmentIds: readonly string[],
    minFrom: string,
    maxTo: string | null,
    tx?: TransactionClient,
  ): Promise<
    { userId: string; departmentId: string; startDate: string; endDate: string | null }[]
  > {
    if (departmentIds.length === 0) return [];
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        status: { not: 'rejected' },
        ...(maxTo ? { startDate: { lte: toAbsenceDate(maxTo) } } : {}),
        OR: [{ endDate: null }, { endDate: { gte: toAbsenceDate(minFrom) } }],
        user: { status: 'active', departmentId: { in: [...departmentIds] } },
      },
      select: {
        userId: true,
        startDate: true,
        endDate: true,
        user: { select: { departmentId: true } },
      },
    });
    return rows
      .filter((r) => r.user.departmentId !== null)
      .map((r) => ({
        userId: r.userId,
        departmentId: r.user.departmentId!,
        startDate: toAbsenceDay(r.startDate),
        endDate: r.endDate ? toAbsenceDay(r.endDate) : null,
      }));
  }

  /** Собственные записи сотрудника по ID (для `POST /absences/requests/seen`). */
  async findOwnedByIds(
    userId: string,
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<AbsenceRecord[]> {
    if (ids.length === 0) return [];
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: { userId, id: { in: [...ids] }, type: { not: 'absenteeism' } },
      select: absenceSelect,
    });
    return rows.map(toAbsenceRecord);
  }

  /** Атомарная отметка просмотра с проверкой `status`, чтобы не затереть параллельное решение. */
  async markEmployeeSeenIfStatusMatches(
    id: string,
    userId: string,
    expectedStatus: AbsenceStatus,
    tier: AbsenceSeenTier,
    seenAt: Date,
    tx?: TransactionClient,
  ): Promise<number> {
    const result = await (tx ?? this.prisma).absence.updateMany({
      where: { id, userId, status: expectedStatus },
      data: { employeeSeenAt: seenAt, employeeSeenTier: tier },
    });
    return result.count;
  }

  /** Кандидаты для утреннего BullMQ-планировщика напоминаний (пачками по `id > cursorId`). */
  async findPlannedReminderCandidates(
    maxStartDate: string,
    take: number,
    cursorId?: string,
    tx?: TransactionClient,
  ): Promise<AbsenceRecord[]> {
    const rows = await (tx ?? this.prisma).absence.findMany({
      where: {
        status: 'planned',
        type: { not: 'absenteeism' },
        startDate: { lte: toAbsenceDate(maxStartDate) },
        user: { status: 'active' },
        OR: [{ reminderSentAt: null }, { dueReminderSentAt: null }],
        ...(cursorId ? { id: { gt: cursorId } } : {}),
      },
      orderBy: [{ id: 'asc' }],
      take,
      select: absenceSelect,
    });
    return rows.map(toAbsenceRecord);
  }

  /** Атомарная фиксация метки напоминания (идемпотентность при гонке воркеров). */
  async claimReminderMark(
    id: string,
    urgency: 'normal' | 'urgent',
    now: Date,
    tx: TransactionClient,
  ): Promise<boolean> {
    if (urgency === 'urgent') {
      const updated = await tx.absence.updateMany({
        where: { id, status: 'planned', dueReminderSentAt: null },
        data: { dueReminderSentAt: now, reminderSentAt: now },
      });
      return updated.count === 1;
    }
    const updated = await tx.absence.updateMany({
      where: { id, status: 'planned', reminderSentAt: null },
      data: { reminderSentAt: now },
    });
    return updated.count === 1;
  }
}
