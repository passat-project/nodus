import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { BOOKING_INCLUDE, type BookingWithRelations } from '../bookings/booking-include.js';

type DbClient = PrismaService | TransactionClient;

/** Стандартное включение связей встречи: участники и исключения серии. */
export const EVENT_INCLUDE = {
  attendees: {
    orderBy: [{ userId: 'asc' as const }],
  },
  exceptions: {
    orderBy: [{ occurrenceStart: 'asc' as const }],
  },
} satisfies Prisma.CalendarEventInclude;

/** Встреча календаря со всеми участниками и исключениями. */
export type CalendarEventWithRelations = Prisma.CalendarEventGetPayload<{
  include: typeof EVENT_INCLUDE;
}>;

/** Заблокированная строка исключения для безопасного обновления `override_rsvp_json`. */
export interface LockedExceptionRow {
  id: string;
  override_rsvp_json: unknown;
}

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
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
        FROM "calendar_events"
       WHERE "id" = ${id}::uuid
         FOR UPDATE
    `;
    return rows[0] ?? null;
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
    const audienceFilters: Prisma.CalendarEventWhereInput[] = [];
    if (options.userIds.length > 0) {
      const uniqueIds = [...new Set(options.userIds)];
      audienceFilters.push(
        { organizerId: { in: uniqueIds } },
        { attendees: { some: { userId: { in: uniqueIds } } } },
        { exceptions: { some: { overrideAttendeeIds: { hasSome: uniqueIds } } } },
      );
    }
    if (options.includeCompany) {
      audienceFilters.push(
        { isCompanyEvent: true },
        { exceptions: { some: { overrideIsCompanyEvent: true } } },
      );
    }
    if (audienceFilters.length === 0) return [];

    return this.db(tx).calendarEvent.findMany({
      where: {
        cancelledAt: null,
        AND: [
          { OR: audienceFilters },
          {
            OR: [
              // Одиночные встречи в окне.
              {
                recurrenceJson: { equals: null as unknown as Prisma.InputJsonValue },
                startsAt: { lt: to },
                endsAt: { gt: from },
              },
              // Повторяющиеся серии, активные на момент окна (с запасом maxDurationDays на границе).
              {
                recurrenceJson: { not: { equals: null as unknown as Prisma.InputJsonValue } },
                startsAt: { lt: to },
                OR: [
                  { recurrenceUntil: null },
                  { recurrenceUntil: { gte: new Date(from.getTime() - 32 * 86_400_000) } },
                ],
              },
              // Исключения, перенесённые внутрь окна из-за пределов исходного периода.
              {
                exceptions: {
                  some: {
                    isCancelled: false,
                    overrideStartsAt: { lt: to },
                    overrideEndsAt: { gt: from },
                  },
                },
              },
            ],
          },
        ],
      },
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
    await tx.calendarEventException.update({
      where: { id },
      data: { overrideRsvpJson },
    });
  }

  /** Переносит будущие исключения при разбиении серии (`scope: 'following'`). */
  async moveExceptionsToEvent(
    fromEventId: string,
    toEventId: string,
    sinceOccurrenceStart: Date,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.calendarEventException.updateMany({
      where: { eventId: fromEventId, occurrenceStart: { gte: sinceOccurrenceStart } },
      data: { eventId: toEventId },
    });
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

  /** Загружает родительские брони ресурсов, привязанные к списку встреч (`event_id`). */
  async findBookingsByEventIds(
    eventIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<BookingWithRelations[]> {
    if (eventIds.length === 0) return [];
    return this.db(tx).resourceBooking.findMany({
      where: {
        eventId: { in: [...eventIds] },
        linkedParentBookingId: null,
      },
      include: BOOKING_INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
    });
  }
}
