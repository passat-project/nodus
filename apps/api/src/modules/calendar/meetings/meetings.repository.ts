import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { serializationRetryError } from './meetings-write.helpers.js';
import {
  EVENT_INCLUDE,
  MEETING_BOOKING_LOCK_SELECT,
  MEETING_BOOKING_SELECT,
  buildFindInWindowWhere,
  type CalendarEventWithRelations,
  type LockedExceptionRow,
  type MeetingBookingLockSlice,
  type MeetingResourceBookingSlice,
} from './meetings-repository.types.js';

export * from './meetings-repository.types.js';

type DbClient = PrismaService | TransactionClient;

/**
 * Репозиторий встреч, участников и исключений (`calendar_events`, `calendar_event_attendees`,
 * `calendar_event_exceptions`, #471 Р1/Р2). Изолирует Prisma/SQL от доменных сервисов.
 */
@Injectable()
export class MeetingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: TransactionClient): DbClient {
    return tx ?? this.prisma;
  }

  /** Поиск встречи по ID со всеми участниками и исключениями. */
  async findById(id: string, tx?: TransactionClient): Promise<CalendarEventWithRelations | null> {
    return this.db(tx).calendarEvent.findUnique({ where: { id }, include: EVENT_INCLUDE });
  }

  /** Блокирует строку встречи `FOR UPDATE` (шаг 3 четырёхшагового протокола локов Р3). */
  async lockEventForUpdate(id: string, tx: TransactionClient): Promise<{ id: string } | null> {
    const rows = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT "id" FROM "calendar_events" WHERE "id" = ${id}::uuid FOR UPDATE`;
    return rows[0] ?? null;
  }

  /** Детерминированно блокирует набор встреч `ORDER BY id ASC FOR UPDATE` (защита от deadlock). */
  async lockEventsForUpdate(
    ids: readonly string[],
    tx: TransactionClient,
  ): Promise<Array<{ id: string }>> {
    const unique = [...new Set(ids)].sort();
    if (unique.length === 0) return [];
    return tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
        FROM "calendar_events"
       WHERE "id" = ANY(${unique}::uuid[])
       ORDER BY "id" ASC
         FOR UPDATE
    `;
  }

  /**
   * Загружает встречи, потенциально пересекающие окно `[from, to)`:
   * - одиночные события с `starts_at < to AND ends_at > from`;
   * - серии с `starts_at < to AND (recurrence_until IS NULL OR recurrence_until >= from)`;
   * - серии с перенесёнными исключениями, попадающими в `[from, to)`.
   */
  async findInWindow(
    from: Date,
    to: Date,
    options: {
      userIds: readonly string[];
      includeCompany: boolean;
    },
    tx?: TransactionClient,
  ): Promise<CalendarEventWithRelations[]> {
    const where = buildFindInWindowWhere(from, to, options);
    if (!where) return [];
    return this.db(tx).calendarEvent.findMany({
      where,
      include: EVENT_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: 1500,
    });
  }

  /** Создаёт новую встречу вместе с участниками. */
  async createEvent(
    data: Prisma.CalendarEventUncheckedCreateInput,
    attendees: readonly Prisma.CalendarEventAttendeeCreateManyInput[],
    tx: TransactionClient,
  ): Promise<CalendarEventWithRelations> {
    await tx.calendarEvent.create({ data });
    if (attendees.length > 0) {
      await tx.calendarEventAttendee.createMany({ data: [...attendees] });
    }
    return (await this.findById(data.id!, tx))!;
  }

  /** Обновляет поля master-записи встречи. */
  async updateEvent(
    id: string,
    data: Prisma.CalendarEventUncheckedUpdateInput,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.calendarEvent.update({ where: { id }, data });
  }

  /** Полностью заменяет список участников встречи (сохраняя статусы или сбрасывая их). */
  async replaceAttendees(
    eventId: string,
    rows: readonly Prisma.CalendarEventAttendeeCreateManyInput[],
    tx: TransactionClient,
  ): Promise<void> {
    await tx.calendarEventAttendee.deleteMany({ where: { eventId } });
    if (rows.length > 0) {
      await tx.calendarEventAttendee.createMany({ data: [...rows] });
    }
  }

  /** Добавляет или обновляет RSVP-ответ участника на уровне серии. */
  async upsertAttendee(
    eventId: string,
    userId: string,
    data: { rsvpStatus: string; rsvpComment: string | null; respondedAt: Date },
    tx: TransactionClient,
  ): Promise<void> {
    await tx.calendarEventAttendee.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId, ...data },
      update: data,
    });
  }

  /** Сбрасывает `override_rsvp_json` у всех исключений серии (при изменении времени/правила). */
  async clearExceptionRsvps(
    eventId: string,
    tx: TransactionClient,
    fromOccurrenceStart?: Date,
  ): Promise<void> {
    await tx.calendarEventException.updateMany({
      where: {
        eventId,
        ...(fromOccurrenceStart ? { occurrenceStart: { gte: fromOccurrenceStart } } : {}),
      },
      data: { overrideRsvpJson: {} },
    });
  }

  /** Upsert исключения отдельного вхождения серии. */
  async upsertException(
    eventId: string,
    occurrenceStart: Date,
    createData: Prisma.CalendarEventExceptionUncheckedCreateInput,
    updateData: Prisma.CalendarEventExceptionUncheckedUpdateInput,
    tx: TransactionClient,
  ) {
    return tx.calendarEventException.upsert({
      where: { eventId_occurrenceStart: { eventId, occurrenceStart } },
      create: createData,
      update: updateData,
    });
  }

  /**
   * Атомарно гарантирует наличие строки исключения и захватывает её `FOR UPDATE`,
   * исключая потерю конкурентных ответов RSVP в JSONB `override_rsvp_json` (Р2).
   */
  async lockExceptionForRsvp(
    eventId: string,
    occurrenceStart: Date,
    newId: string,
    tx: TransactionClient,
  ): Promise<LockedExceptionRow> {
    await tx.$executeRaw`
      INSERT INTO "calendar_event_exceptions" ("id", "event_id", "occurrence_start", "updated_at")
      VALUES (${newId}::uuid, ${eventId}::uuid, ${occurrenceStart}, CURRENT_TIMESTAMP)
      ON CONFLICT ("event_id", "occurrence_start") DO NOTHING
    `;
    const rows = await tx.$queryRaw<LockedExceptionRow[]>`
      SELECT "id", "override_rsvp_json"
        FROM "calendar_event_exceptions"
       WHERE "event_id" = ${eventId}::uuid
         AND "occurrence_start" = ${occurrenceStart}
         FOR UPDATE
    `;
    return rows[0]!;
  }

  /** Обновляет JSONB `override_rsvp_json` строки исключения. */
  async updateExceptionRsvpJson(
    id: string,
    overrideRsvpJson: Prisma.InputJsonValue,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.calendarEventException.update({ where: { id }, data: { overrideRsvpJson } });
  }

  /** Одним SQL удаляет ключ `userId` из `override_rsvp_json` всех исключений серии (без N+1). */
  async clearUserRsvpFromExceptions(
    eventId: string,
    userId: string,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE "calendar_event_exceptions"
         SET "override_rsvp_json" = "override_rsvp_json" - ${userId}, "updated_at" = CURRENT_TIMESTAMP
       WHERE "event_id" = ${eventId}::uuid AND "override_rsvp_json" ? ${userId}
    `;
  }

  /** Переносит будущие исключения строго после точки разбиения (`scope: 'following'`). */
  async moveExceptionsToEvent(
    fromEventId: string,
    toEventId: string,
    afterOccurrenceStart: Date,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.calendarEventException.updateMany({
      where: { eventId: fromEventId, occurrenceStart: { gt: afterOccurrenceStart } },
      data: { eventId: toEventId },
    });
  }

  /** Удаляет исключение конкретного вхождения (например, точки разбиения `stampDate`). */
  async deleteExceptionForOccurrence(
    eventId: string,
    occurrenceStart: Date,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.calendarEventException.deleteMany({ where: { eventId, occurrenceStart } });
  }

  /** Удаляет исключения серии начиная с `sinceOccurrenceStart` (или все, если не задано). */
  async deleteExceptions(
    eventId: string,
    tx: TransactionClient,
    sinceOccurrenceStart?: Date,
  ): Promise<void> {
    await tx.calendarEventException.deleteMany({
      where: {
        eventId,
        ...(sinceOccurrenceStart ? { occurrenceStart: { gte: sinceOccurrenceStart } } : {}),
      },
    });
  }

  /** Ищет общий `conversationId` среди всех частей серии с тем же `seriesRootId`. */
  async findSeriesConversationId(
    eventId: string,
    seriesRootId: string | null,
    tx?: TransactionClient,
  ): Promise<string | null> {
    const rootId = seriesRootId ?? eventId;
    const row = await this.db(tx).calendarEvent.findFirst({
      where: {
        conversationId: { not: null },
        OR: [{ id: rootId }, { seriesRootId: rootId }],
      },
      select: { conversationId: true },
    });
    return row?.conversationId ?? null;
  }

  /** Привязывает общий чат ко всем частям серии (`id = rootId OR series_root_id = rootId`). */
  async attachSeriesConversation(
    eventId: string,
    seriesRootId: string | null,
    conversationId: string,
    tx: TransactionClient,
  ): Promise<void> {
    const rootId = seriesRootId ?? eventId;
    await tx.calendarEvent.updateMany({
      where: { OR: [{ id: rootId }, { seriesRootId: rootId }] },
      data: { conversationId },
    });
  }

  /** Атомарно отсоединяет хвосты (`series_root_id = rootEventId`) на нового корня под `ORDER BY id ASC FOR UPDATE`. */
  async detachSeriesChildren(rootEventId: string, tx: TransactionClient): Promise<void> {
    const locked = await tx.$queryRaw<Array<{ id: string; startsAt: Date }>>`
      SELECT "id", "starts_at" AS "startsAt" FROM "calendar_events"
       WHERE "series_root_id" = ${rootEventId}::uuid ORDER BY "id" ASC FOR UPDATE
    `;
    const lockedIds = new Set(locked.map((c) => c.id));
    const current = await tx.calendarEvent.findMany({
      where: { seriesRootId: rootEventId },
      select: { id: true },
    });
    if (current.some((c) => !lockedIds.has(c.id))) throw serializationRetryError();
    if (locked.length === 0) return;
    const [newRoot, ...rest] = [...locked].sort(
      (a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id),
    );
    await tx.calendarEvent.updateMany({
      where: { id: newRoot!.id, seriesRootId: rootEventId },
      data: { seriesRootId: null },
    });
    if (rest.length > 0) {
      await tx.calendarEvent.updateMany({
        where: { id: { in: rest.map((c) => c.id) }, seriesRootId: rootEventId },
        data: { seriesRootId: newRoot!.id },
      });
    }
  }

  /** Узкая ограниченная выборка броней для сетки/карточки/виджета (без тяжёлых JOIN-ов). */
  async findBookingsForWindow(
    eventIds: readonly string[],
    occurrenceStarts?: readonly Date[],
    tx?: TransactionClient,
  ): Promise<MeetingResourceBookingSlice[]> {
    if (eventIds.length === 0) return [];
    return this.db(tx).resourceBooking.findMany({
      where: {
        eventId: { in: [...eventIds] },
        linkedParentBookingId: null,
        ...(occurrenceStarts && occurrenceStarts.length > 0
          ? {
              OR: [
                { eventOccurrenceStart: { in: [...occurrenceStarts] } },
                { eventOccurrenceStart: null },
              ],
            }
          : {}),
      },
      select: MEETING_BOOKING_SELECT,
      orderBy: [{ createdAt: 'desc' }],
      take: 5000,
    });
  }

  /** Загружает активные родительские брони (`pending`/`confirmed`), привязанные к встречам (для локов и отмены). */
  async findBookingsByEventIds(
    eventIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<MeetingBookingLockSlice[]> {
    if (eventIds.length === 0) return [];
    return this.db(tx).resourceBooking.findMany({
      where: {
        eventId: { in: [...eventIds] },
        linkedParentBookingId: null,
        status: { in: ['pending', 'confirmed'] },
      },
      select: MEETING_BOOKING_LOCK_SELECT,
      orderBy: [{ createdAt: 'desc' }],
      take: 5000,
    });
  }

  /** Сбрасывает ссылку на удалённую администратором беседу у всех встреч серии (#1688). */
  async clearConversationId(conversationId: string, tx?: TransactionClient): Promise<number> {
    return (
      await this.db(tx).calendarEvent.updateMany({
        where: { conversationId },
        data: { conversationId: null },
      })
    ).count;
  }
}
