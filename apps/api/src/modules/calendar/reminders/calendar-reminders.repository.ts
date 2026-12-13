import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma } from '../../../generated/prisma/client.js';

type DbClient = PrismaService | TransactionClient;

/** Заблокированная строка напоминания для доставки воркером (`FOR UPDATE SKIP LOCKED`). */
export interface LockedCalendarReminderRow {
  id: string;
  kind: string;
  entity_id: string;
  occurrence_start: Date;
  user_id: string;
  due_at: Date;
  idempotency_key: string;
}

/**
 * Репозиторий запланированных напоминаний (`calendar_reminders`, #471 Р6).
 * Работает с очередью напоминаний в Postgres через `FOR UPDATE SKIP LOCKED`
 * и идемпотентные вставки `ON CONFLICT (idempotency_key) DO NOTHING`.
 */
@Injectable()
export class CalendarRemindersRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: TransactionClient): DbClient {
    return tx ?? this.prisma;
  }

  /** Отменяет ожидающие (`pending`) напоминания для сущности с опциональной фильтрацией. */
  async cancelPendingForEntity(
    entityId: string,
    tx: TransactionClient,
    filter?: {
      kind?: 'meeting_reminder' | 'booking_return_due';
      userId?: string;
      occurrenceStart?: Date;
      fromOccurrenceStart?: Date;
    },
  ): Promise<number> {
    const result = await tx.calendarReminder.updateMany({
      where: {
        entityId,
        status: 'pending',
        ...(filter?.kind ? { kind: filter.kind } : {}),
        ...(filter?.userId ? { userId: filter.userId } : {}),
        ...(filter?.occurrenceStart ? { occurrenceStart: filter.occurrenceStart } : {}),
        ...(filter?.fromOccurrenceStart
          ? { occurrenceStart: { gte: filter.fromOccurrenceStart } }
          : {}),
      },
      data: { status: 'cancelled' },
    });
    return result.count;
  }

  /** Массово отменяет ожидающие напоминания для списка сущностей (например, набора броней). */
  async cancelPendingForEntities(
    entityIds: readonly string[],
    kind: 'meeting_reminder' | 'booking_return_due',
    tx: TransactionClient,
  ): Promise<number> {
    if (entityIds.length === 0) return 0;
    const result = await tx.calendarReminder.updateMany({
      where: { entityId: { in: [...entityIds] }, kind, status: 'pending' },
      data: { status: 'cancelled' },
    });
    return result.count;
  }

  /** Идемпотентная батчевая вставка напоминаний (уже `sent`/`cancelled` строки не воскресают). */
  async insertManyIgnoreConflicts(
    rows: readonly Prisma.CalendarReminderCreateManyInput[],
    tx: TransactionClient,
  ): Promise<number> {
    if (rows.length === 0) return 0;
    const result = await tx.calendarReminder.createMany({
      data: [...rows],
      skipDuplicates: true,
    });
    return result.count;
  }

  /** Забирает порцию созревших `pending`-напоминаний с блокировкой `FOR UPDATE SKIP LOCKED`. */
  async lockDuePending(
    limit: number,
    now: Date,
    tx: TransactionClient,
  ): Promise<LockedCalendarReminderRow[]> {
    return tx.$queryRaw<LockedCalendarReminderRow[]>`
      SELECT "id", "kind", "entity_id", "occurrence_start", "user_id", "due_at", "idempotency_key"
        FROM "calendar_reminders"
       WHERE "status" = 'pending'
         AND "due_at" <= ${now}
       ORDER BY "due_at" ASC, "id" ASC
       LIMIT ${limit}
         FOR UPDATE SKIP LOCKED
    `;
  }

  /** Массово переводит обработанные напоминания в `sent` или `cancelled`. */
  async markStatus(
    ids: readonly string[],
    status: 'sent' | 'cancelled',
    sentAt: Date | null,
    tx: TransactionClient,
  ): Promise<void> {
    if (ids.length === 0) return;
    await tx.calendarReminder.updateMany({
      where: { id: { in: [...ids] } },
      data: { status, ...(sentAt ? { sentAt } : {}) },
    });
  }

  /** Загружает встречи по списку ID вместе с участниками и исключениями (для sweeper и sync). */
  async findEventsWithDetails(eventIds: readonly string[], tx?: TransactionClient) {
    if (eventIds.length === 0) return [];
    return this.db(tx).calendarEvent.findMany({
      where: { id: { in: [...eventIds] } },
      include: { attendees: true, exceptions: true },
    });
  }

  /** Загружает активные повторяющиеся серии, не завершившиеся до `now` (для продления горизонта). */
  async findActiveRecurringEvents(now: Date, tx?: TransactionClient) {
    return this.db(tx).calendarEvent.findMany({
      where: {
        cancelledAt: null,
        recurrenceJson: { not: { equals: null as unknown as Prisma.InputJsonValue } },
        OR: [{ recurrenceUntil: null }, { recurrenceUntil: { gte: now } }],
      },
      include: { attendees: true, exceptions: true },
      take: 2000,
    });
  }

  /** Загружает брони по списку ID для проверки актуальности напоминания о возврате. */
  async findBookingsByIds(bookingIds: readonly string[], tx?: TransactionClient) {
    if (bookingIds.length === 0) return [];
    return this.db(tx).resourceBooking.findMany({
      where: { id: { in: [...bookingIds] } },
      select: {
        id: true,
        resourceId: true,
        holderUserId: true,
        status: true,
        startsAt: true,
        endsAt: true,
        resource: { select: { name: true } },
      },
    });
  }
}
