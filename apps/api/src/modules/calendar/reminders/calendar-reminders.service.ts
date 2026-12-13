import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CALENDAR_EVENTS, RESOURCE_EVENTS } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  buildEventReminderRows,
  buildReminderIdempotencyKey,
  parseReminderOverrideRsvp,
} from './calendar-reminders.builder.js';
import {
  CalendarRemindersRepository,
  type LockedCalendarReminderRow,
} from './calendar-reminders.repository.js';

export { buildReminderIdempotencyKey } from './calendar-reminders.builder.js';

/** Минимальная длительность срочной брони для напоминания о возврате за 24 ч (2 суток). */
const RETURN_DUE_MIN_DURATION_MS = 2 * 86_400_000;
/** За сколько минут до конца длительной брони напоминать о возврате (24 ч). */
const RETURN_DUE_LEAD_MINUTES = 1440;
/** Размер одного пакета в `sweepOnce()` (`FOR UPDATE SKIP LOCKED`). */
const SWEEP_BATCH_LIMIT = 200;

/**
 * Сервис надёжных напоминаний модуля `calendar` (#471 Р6):
 * - синхронизирует `calendar_reminders` в той же транзакции при мутациях встреч и броней;
 * - обходит созревшие строки через `sweepOnce()` (`FOR UPDATE SKIP LOCKED`);
 * - продлевает 35-дневный горизонт повторяющихся серий через `extendHorizon()`.
 */
@Injectable()
export class CalendarRemindersService {
  constructor(
    private readonly repo: CalendarRemindersRepository,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    private readonly featureFlags: FeatureFlagService,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Пересобирает ожидающие напоминания для встречи на горизонт 35 дней в рамках транзакции. */
  async syncForEventTx(tx: TransactionClient, eventId: string, now = new Date()): Promise<void> {
    await this.repo.cancelPendingForEntity(eventId, tx, { kind: 'meeting_reminder' });
    const [event] = await this.repo.findEventsWithDetails([eventId], tx);
    if (!event || event.cancelledAt) return;
    const rows = buildEventReminderRows(event, now, null);
    await this.repo.insertManyIgnoreConflicts(rows, tx);
  }

  /** Отменяет ожидающие напоминания встречи (полностью, по вхождению или участнику). */
  async cancelForEventTx(
    tx: TransactionClient,
    eventId: string,
    filter?: { userId?: string; occurrenceStart?: Date; fromOccurrenceStart?: Date },
  ): Promise<void> {
    await this.repo.cancelPendingForEntity(eventId, tx, {
      kind: 'meeting_reminder',
      ...filter,
    });
  }

  /** Синхронизирует напоминание `booking_return_due` за 24 ч для длительных броней (≥ 2 дней). */
  async syncBookingReturnReminderTx(
    tx: TransactionClient,
    booking: {
      id: string;
      holderUserId: string;
      startsAt: Date;
      endsAt: Date | null;
      status: string;
    },
    now = new Date(),
  ): Promise<void> {
    await this.repo.cancelPendingForEntity(booking.id, tx, { kind: 'booking_return_due' });
    if (
      !booking.endsAt ||
      (booking.status !== 'confirmed' && booking.status !== 'pending') ||
      booking.endsAt.getTime() - booking.startsAt.getTime() < RETURN_DUE_MIN_DURATION_MS
    ) {
      return;
    }
    const dueAt = new Date(booking.endsAt.getTime() - RETURN_DUE_LEAD_MINUTES * 60_000);
    if (dueAt.getTime() <= now.getTime()) return;
    const occurrenceIso = booking.endsAt.toISOString();
    await this.repo.insertManyIgnoreConflicts(
      [
        {
          id: randomUUID(),
          kind: 'booking_return_due',
          entityId: booking.id,
          occurrenceStart: booking.endsAt,
          userId: booking.holderUserId,
          dueAt,
          status: 'pending',
          idempotencyKey: buildReminderIdempotencyKey(
            'booking_return_due',
            booking.id,
            occurrenceIso,
            booking.holderUserId,
            RETURN_DUE_LEAD_MINUTES,
          ),
        },
      ],
      tx,
    );
  }

  /** Отменяет ожидающие напоминания о возврате для списка отменённых/закрытых броней. */
  async cancelForBookingsTx(tx: TransactionClient, bookingIds: readonly string[]): Promise<void> {
    await this.repo.cancelPendingForEntities(bookingIds, 'booking_return_due', tx);
  }

  /**
   * Забирает до 200 созревших `pending`-напоминаний (`FOR UPDATE SKIP LOCKED`),
   * отсекает уволенных/отменённые/отклонённые и эмитит outbox-события доставки.
   */
  async sweepOnce(now = new Date()): Promise<{ sent: number; cancelled: number }> {
    if (!(await this.featureFlags.isEnabled('calendar'))) {
      return { sent: 0, cancelled: 0 };
    }
    return this.txRunner.run(async (tx) => {
      const due = await this.repo.lockDuePending(SWEEP_BATCH_LIMIT, now, tx);
      if (due.length === 0) return { sent: 0, cancelled: 0 };

      const activeUsers = new Set(
        await this.users.filterActiveUserIds([...new Set(due.map((r) => r.user_id))], tx),
      );
      const meetingIds = [
        ...new Set(due.filter((r) => r.kind === 'meeting_reminder').map((r) => r.entity_id)),
      ];
      const bookingIds = [
        ...new Set(due.filter((r) => r.kind === 'booking_return_due').map((r) => r.entity_id)),
      ];
      const [events, bookings] = await Promise.all([
        this.repo.findEventsWithDetails(meetingIds, tx),
        this.repo.findBookingsByIds(bookingIds, tx),
      ]);
      const eventMap = new Map(events.map((e) => [e.id, e]));
      const bookingMap = new Map(bookings.map((b) => [b.id, b]));

      const sentIds: string[] = [];
      const cancelledIds: string[] = [];
      for (const row of due) {
        if (!activeUsers.has(row.user_id)) {
          cancelledIds.push(row.id);
          continue;
        }
        if (row.kind === 'meeting_reminder') {
          const ok = await this.dispatchMeetingReminder(tx, row, eventMap.get(row.entity_id));
          if (ok) sentIds.push(row.id);
          else cancelledIds.push(row.id);
          continue;
        }
        if (row.kind === 'booking_return_due') {
          const ok = await this.dispatchBookingReturnDue(tx, row, bookingMap.get(row.entity_id));
          if (ok) sentIds.push(row.id);
          else cancelledIds.push(row.id);
          continue;
        }
        cancelledIds.push(row.id);
      }

      await this.repo.markStatus(sentIds, 'sent', now, tx);
      await this.repo.markStatus(cancelledIds, 'cancelled', null, tx);
      return { sent: sentIds.length, cancelled: cancelledIds.length };
    });
  }

  /**
   * Продлевает горизонт напоминаний активных повторяющихся серий на `[now, now + 35 дней]`.
   * Повторный запуск безопасен: `ON CONFLICT (idempotency_key) DO NOTHING` не воскрешает `sent`/`cancelled`.
   */
  async extendHorizon(now = new Date()): Promise<{ inserted: number }> {
    if (!(await this.featureFlags.isEnabled('calendar'))) {
      return { inserted: 0 };
    }
    const events = await this.repo.findActiveRecurringEvents(now);
    if (events.length === 0) return { inserted: 0 };
    const allUserIds = [
      ...new Set(
        events.flatMap((e) => [
          e.organizerId,
          ...e.attendees.map((a) => a.userId),
          ...e.exceptions.flatMap((ex) => ex.overrideAttendeeIds),
        ]),
      ),
    ];
    const activeUsers = new Set(await this.users.filterActiveUserIds(allUserIds));
    const rows = events.flatMap((e) => buildEventReminderRows(e, now, activeUsers));
    if (rows.length === 0) return { inserted: 0 };
    const inserted = await this.txRunner.run((tx) => this.repo.insertManyIgnoreConflicts(rows, tx));
    return { inserted };
  }

  /** Проверяет актуальность напоминания встречи и отправляет `calendar.reminder_triggered`. */
  private async dispatchMeetingReminder(
    tx: TransactionClient,
    row: LockedCalendarReminderRow,
    event:
      Awaited<ReturnType<CalendarRemindersRepository['findEventsWithDetails']>>[number] | undefined,
  ): Promise<boolean> {
    if (!event || event.cancelledAt) return false;
    const occIso = row.occurrence_start.toISOString();
    const ex = event.exceptions.find((item) => item.occurrenceStart.toISOString() === occIso);
    if (ex?.isCancelled) return false;

    const overrideRsvp = parseReminderOverrideRsvp(ex?.overrideRsvpJson);
    const isOrganizer = row.user_id === event.organizerId;
    const baseAttendee = event.attendees.find((a) => a.userId === row.user_id);
    const isInOverride = ex?.overrideAttendeesSet
      ? ex.overrideAttendeeIds.includes(row.user_id)
      : Boolean(baseAttendee);
    const isCompany = ex?.overrideIsCompanyEvent ?? event.isCompanyEvent;
    const hasCompanyReply =
      isCompany && (Boolean(baseAttendee) || Boolean(overrideRsvp[row.user_id]));
    if (!isOrganizer && !isInOverride && !hasCompanyReply) return false;

    const rsvp = isOrganizer
      ? 'accepted'
      : (overrideRsvp[row.user_id]?.status ?? baseAttendee?.rsvpStatus ?? 'pending');
    if (rsvp === 'declined') return false;

    const startsAt = (ex?.overrideStartsAt ?? row.occurrence_start).toISOString();
    const visibility = (ex?.overrideVisibility ?? event.visibility) as 'default' | 'private';
    const title = ex?.overrideTitle ?? event.title;
    await this.events.emit(
      tx,
      CALENDAR_EVENTS.REMINDER_TRIGGERED,
      {
        eventId: event.id,
        occurrenceStart: occIso,
        title,
        visibility,
        startsAt,
        recipientIds: [row.user_id],
      },
      { actorId: null, aggregateType: 'calendar_event', aggregateId: event.id },
    );
    return true;
  }

  /** Проверяет актуальность напоминания о возврате брони и отправляет `resource.booking_return_due`. */
  private async dispatchBookingReturnDue(
    tx: TransactionClient,
    row: LockedCalendarReminderRow,
    booking:
      Awaited<ReturnType<CalendarRemindersRepository['findBookingsByIds']>>[number] | undefined,
  ): Promise<boolean> {
    if (
      !booking ||
      booking.status !== 'confirmed' ||
      !booking.endsAt ||
      booking.holderUserId !== row.user_id ||
      booking.endsAt.getTime() !== row.occurrence_start.getTime()
    ) {
      return false;
    }
    await this.events.emit(
      tx,
      RESOURCE_EVENTS.BOOKING_RETURN_DUE,
      {
        bookingId: booking.id,
        resourceId: booking.resourceId,
        resourceName: booking.resource.name,
        holderUserId: booking.holderUserId,
        endsAt: booking.endsAt.toISOString(),
      },
      { actorId: null, aggregateType: 'resource_booking', aggregateId: booking.id },
    );
    return true;
  }
}
