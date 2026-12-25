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
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  buildEventReminderRows,
  buildReminderIdempotencyKey,
  parseReminderOverrideRsvp,
  validateMeetingReminderRow,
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
/** Предохранитель максимального числа батчей за один минутный тик `sweepOnce()`. */
const SWEEP_MAX_BATCHES = 10;
/** Размер одного пакета серий в `extendHorizon()`. */
const HORIZON_BATCH_SIZE = 100;

/** Входные данные брони для планирования напоминания о возврате (`booking_return_due`). */
export interface BookingReturnReminderInput {
  id: string;
  holderUserId: string;
  startsAt: Date;
  endsAt: Date | null;
  status: string;
}

/**
 * Сервис надёжных напоминаний модуля `calendar` (#471 Р6):
 * - синхронизирует `calendar_reminders` в той же транзакции при мутациях встреч и броней;
 * - обходит созревшие строки батчами через `sweepOnce()` (`FOR UPDATE SKIP LOCKED`);
 * - продлевает 35-дневный горизонт повторяющихся серий батчами через `extendHorizon()`.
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

  /** Пересобирает `pending`-напоминания встречи (или одного участника) без затрагивания `sent`. */
  async syncForEventTx(
    tx: TransactionClient,
    eventId: string,
    now = new Date(),
    onlyUserId?: string,
  ): Promise<void> {
    await this.repo.deletePendingForEntity(eventId, tx, {
      kind: 'meeting_reminder',
      ...(onlyUserId ? { userId: onlyUserId } : {}),
    });
    const [event] = await this.repo.findEventsWithDetails([eventId], tx);
    if (!event || event.cancelledAt) return;
    const rows = buildEventReminderRows(event, now, null, onlyUserId);
    await this.repo.insertManyIgnoreConflicts(rows, tx);
  }

  /** Отменяет ожидающие напоминания встречи (полностью, по вхождению или участнику). */
  async cancelForEventTx(
    tx: TransactionClient,
    eventId: string,
    filter?: { userId?: string; occurrenceStart?: Date; fromOccurrenceStart?: Date },
  ): Promise<void> {
    await this.repo.deletePendingForEntity(eventId, tx, {
      kind: 'meeting_reminder',
      ...filter,
    });
  }

  /** Батчево синхронизирует напоминания `booking_return_due` за 24 ч для длительных броней (≥ 2 дней). */
  async syncBookingReturnRemindersBatchTx(
    tx: TransactionClient,
    bookings: readonly BookingReturnReminderInput[],
    options: { isNew: boolean },
    now = new Date(),
  ): Promise<void> {
    if (bookings.length === 0) return;
    if (!options.isNew) {
      await this.repo.deletePendingForEntities(
        bookings.map((b) => b.id),
        'booking_return_due',
        tx,
      );
    }
    const rows: Prisma.CalendarReminderCreateManyInput[] = [];
    for (const booking of bookings) {
      if (
        !booking.endsAt ||
        (booking.status !== 'confirmed' && booking.status !== 'pending') ||
        booking.endsAt.getTime() - booking.startsAt.getTime() < RETURN_DUE_MIN_DURATION_MS
      ) {
        continue;
      }
      const dueAt = new Date(booking.endsAt.getTime() - RETURN_DUE_LEAD_MINUTES * 60_000);
      if (dueAt.getTime() <= now.getTime()) continue;
      rows.push({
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
          booking.endsAt.toISOString(),
          booking.holderUserId,
          RETURN_DUE_LEAD_MINUTES,
          dueAt.toISOString(),
        ),
      });
    }
    await this.repo.insertManyIgnoreConflicts(rows, tx);
  }

  /** Синхронизирует напоминание `booking_return_due` для одной брони. */
  async syncBookingReturnReminderTx(
    tx: TransactionClient,
    booking: BookingReturnReminderInput,
    now = new Date(),
  ): Promise<void> {
    await this.syncBookingReturnRemindersBatchTx(tx, [booking], { isNew: false }, now);
  }

  /** Удаляет ожидающие напоминания о возврате для списка отменённых/закрытых броней. */
  async cancelForBookingsTx(tx: TransactionClient, bookingIds: readonly string[]): Promise<void> {
    await this.repo.deletePendingForEntities(bookingIds, 'booking_return_due', tx);
  }

  /**
   * Дренирует созревшие `pending`-напоминания короткими транзакциями по 200 строк (`FOR UPDATE SKIP LOCKED`),
   * группируя `calendar.reminder_triggered` по `(eventId, occurrenceStart)` без шторма outbox.
   */
  async sweepOnce(now = new Date()): Promise<{ sent: number; cancelled: number }> {
    if (!(await this.featureFlags.isEnabled('calendar'))) {
      return { sent: 0, cancelled: 0 };
    }
    let totalSent = 0;
    let totalCancelled = 0;
    for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch += 1) {
      const step = await this.sweepBatch(now);
      totalSent += step.sent;
      totalCancelled += step.cancelled;
      if (step.fetched < SWEEP_BATCH_LIMIT) break;
    }
    return { sent: totalSent, cancelled: totalCancelled };
  }

  /** Обрабатывает один пакет до 200 созревших напоминаний внутри короткой транзакции. */
  private async sweepBatch(
    now: Date,
  ): Promise<{ fetched: number; sent: number; cancelled: number }> {
    return this.txRunner.run(async (tx) => {
      const due = await this.repo.lockDuePending(SWEEP_BATCH_LIMIT, now, tx);
      if (due.length === 0) return { fetched: 0, sent: 0, cancelled: 0 };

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
      const meetingGroups = new Map<
        string,
        {
          eventId: string;
          occurrenceStart: string;
          title: string;
          visibility: 'default' | 'private';
          startsAt: string;
          recipientIds: string[];
        }
      >();

      for (const row of due) {
        if (!activeUsers.has(row.user_id)) {
          cancelledIds.push(row.id);
          continue;
        }
        if (row.kind === 'meeting_reminder') {
          const valid = validateMeetingReminderRow(row, eventMap.get(row.entity_id), now);
          if (!valid) {
            cancelledIds.push(row.id);
            continue;
          }
          const groupKey = `${valid.eventId}:${valid.occurrenceStart}`;
          const existing = meetingGroups.get(groupKey);
          if (existing) {
            if (!existing.recipientIds.includes(row.user_id))
              existing.recipientIds.push(row.user_id);
          } else {
            meetingGroups.set(groupKey, { ...valid, recipientIds: [row.user_id] });
          }
          sentIds.push(row.id);
          continue;
        }
        if (row.kind === 'booking_return_due') {
          const ok = await this.dispatchBookingReturnDue(
            tx,
            row,
            bookingMap.get(row.entity_id),
            now,
          );
          if (ok) sentIds.push(row.id);
          else cancelledIds.push(row.id);
          continue;
        }
        cancelledIds.push(row.id);
      }

      for (const group of meetingGroups.values()) {
        await this.events.emit(tx, CALENDAR_EVENTS.REMINDER_TRIGGERED, group, {
          actorId: null,
          aggregateType: 'calendar_event',
          aggregateId: group.eventId,
        });
      }

      await this.repo.markStatus(sentIds, 'sent', now, tx);
      await this.repo.markStatus(cancelledIds, 'cancelled', null, tx);
      return { fetched: due.length, sent: sentIds.length, cancelled: cancelledIds.length };
    });
  }

  /**
   * Продлевает горизонт напоминаний активных повторяющихся серий на `[now, now + 35 дней]`
   * батчами по 100 серий в коротких транзакциях (`ON CONFLICT DO NOTHING` не воскрешает `sent`).
   */
  async extendHorizon(now = new Date()): Promise<{ inserted: number }> {
    if (!(await this.featureFlags.isEnabled('calendar'))) {
      return { inserted: 0 };
    }
    let inserted = 0;
    let cursorId: string | undefined;
    for (let page = 0; page < 50; page += 1) {
      const events = await this.repo.findActiveRecurringEvents(now, {
        cursorId,
        take: HORIZON_BATCH_SIZE,
      });
      if (events.length === 0) break;
      cursorId = events.at(-1)!.id;
      const allUserIds = [
        ...new Set(
          events.flatMap((e) => [
            e.organizerId,
            ...e.attendees.map((a) => a.userId),
            ...e.exceptions.flatMap((ex) => [
              ...ex.overrideAttendeeIds,
              ...Object.keys(parseReminderOverrideRsvp(ex.overrideRsvpJson)),
            ]),
          ]),
        ),
      ];
      const activeUsers = new Set(await this.users.filterActiveUserIds(allUserIds));
      const rows = events.flatMap((e) => buildEventReminderRows(e, now, activeUsers));
      if (rows.length > 0) {
        inserted += await this.txRunner.run((tx) => this.repo.insertManyIgnoreConflicts(rows, tx));
      }
      if (events.length < HORIZON_BATCH_SIZE) break;
    }
    return { inserted };
  }

  /** Проверяет актуальность напоминания о возврате брони и отправляет `resource.booking_return_due`. */
  private async dispatchBookingReturnDue(
    tx: TransactionClient,
    row: LockedCalendarReminderRow,
    booking:
      Awaited<ReturnType<CalendarRemindersRepository['findBookingsByIds']>>[number] | undefined,
    now: Date,
  ): Promise<boolean> {
    if (
      !booking ||
      booking.status !== 'confirmed' ||
      !booking.endsAt ||
      booking.endsAt.getTime() <= now.getTime() ||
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
