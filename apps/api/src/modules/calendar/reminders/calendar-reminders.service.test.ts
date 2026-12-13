import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, RESOURCE_EVENTS } from '@nodus/contracts';

import { CalendarRemindersQueue } from './calendar-reminders.queue.js';
import { CalendarRemindersRepository } from './calendar-reminders.repository.js';
import {
  CalendarRemindersService,
  buildReminderIdempotencyKey,
} from './calendar-reminders.service.js';
import { CalendarRemindersWorker } from './calendar-reminders.worker.js';

describe('CalendarRemindersService (#471 Р6)', () => {
  it('sweepOnce отменяет уволенных и отклонённые RSVP, отправляет активные ровно 1 раз и молчит при выключенном флаге', async () => {
    const activeUser = randomUUID();
    const firedUser = randomUUID();
    const eventId = randomUUID();
    const bookingId = randomUUID();
    const occDate = new Date('2026-12-20T10:00:00.000Z');

    const dueRows = [
      {
        id: 'rem-1',
        kind: 'meeting_reminder',
        entity_id: eventId,
        occurrence_start: occDate,
        user_id: activeUser,
        due_at: new Date('2026-12-20T09:45:00.000Z'),
        idempotency_key: buildReminderIdempotencyKey(
          'meeting_reminder',
          eventId,
          occDate.toISOString(),
          activeUser,
          15,
        ),
      },
      {
        id: 'rem-2',
        kind: 'meeting_reminder',
        entity_id: eventId,
        occurrence_start: occDate,
        user_id: firedUser,
        due_at: new Date('2026-12-20T09:45:00.000Z'),
        idempotency_key: buildReminderIdempotencyKey(
          'meeting_reminder',
          eventId,
          occDate.toISOString(),
          firedUser,
          15,
        ),
      },
      {
        id: 'rem-3',
        kind: 'booking_return_due',
        entity_id: bookingId,
        occurrence_start: occDate,
        user_id: activeUser,
        due_at: new Date('2026-12-19T10:00:00.000Z'),
        idempotency_key: buildReminderIdempotencyKey(
          'booking_return_due',
          bookingId,
          occDate.toISOString(),
          activeUser,
          1440,
        ),
      },
    ];

    const emitted: Array<{ type: string; payload: unknown }> = [];
    const marked: Array<{ ids: readonly string[]; status: string }> = [];
    const repo = {
      lockDuePending: vi.fn(async () => dueRows),
      findEventsWithDetails: vi.fn(async () => [
        {
          id: eventId,
          organizerId: activeUser,
          title: 'Совещание',
          visibility: 'default',
          isCompanyEvent: false,
          recurrenceUntil: null,
          reminderMinutes: [15],
          cancelledAt: null,
          attendees: [{ userId: activeUser, rsvpStatus: 'accepted' }],
          exceptions: [],
        },
      ]),
      findBookingsByIds: vi.fn(async () => [
        {
          id: bookingId,
          resourceId: randomUUID(),
          holderUserId: activeUser,
          status: 'confirmed',
          startsAt: new Date('2026-12-17T10:00:00.000Z'),
          endsAt: occDate,
          resource: { name: 'Тепловизор' },
        },
      ]),
      markStatus: vi.fn(async (ids: readonly string[], status: string) => {
        marked.push({ ids, status });
      }),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const events = { emit: vi.fn(async (_tx, type, payload) => emitted.push({ type, payload })) };
    const flags = { isEnabled: vi.fn(async () => true) };
    const users = { filterActiveUserIds: vi.fn(async () => [activeUser]) };

    const service = new CalendarRemindersService(
      repo as never,
      txRunner as never,
      events as never,
      flags as never,
      users as never,
    );

    const res = await service.sweepOnce(new Date('2026-12-20T09:50:00.000Z'));
    expect(res).toEqual({ sent: 2, cancelled: 1 });
    expect(new Set(emitted.map((e) => e.type))).toEqual(
      new Set([CALENDAR_EVENTS.REMINDER_TRIGGERED, RESOURCE_EVENTS.BOOKING_RETURN_DUE]),
    );
    expect(marked).toEqual([
      { ids: ['rem-1', 'rem-3'], status: 'sent' },
      { ids: ['rem-2'], status: 'cancelled' },
    ]);

    flags.isEnabled.mockResolvedValueOnce(false);
    expect(await service.sweepOnce()).toEqual({ sent: 0, cancelled: 0 });
  });

  it('syncBookingReturnReminderTx ставит напоминание за 24 ч только для броней ≥ 2 дней в будущем', async () => {
    const inserted: unknown[] = [];
    const repo = {
      deletePendingForEntity: vi.fn(async () => 0),
      deletePendingForEntities: vi.fn(async () => 0),
      insertManyIgnoreConflicts: vi.fn(async (rows: unknown[]) => {
        inserted.push(...rows);
        return rows.length;
      }),
    };
    const service = new CalendarRemindersService(
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const now = new Date('2026-12-14T10:00:00.000Z');
    // Короткая бронь (1 час) — не создаёт booking_return_due.
    await service.syncBookingReturnReminderTx(
      {} as never,
      {
        id: randomUUID(),
        holderUserId: randomUUID(),
        startsAt: new Date('2026-12-15T10:00:00.000Z'),
        endsAt: new Date('2026-12-15T11:00:00.000Z'),
        status: 'confirmed',
      },
      now,
    );
    expect(inserted).toHaveLength(0);

    // Длительная бронь (3 дня) — создаёт booking_return_due за 24 ч до окончания.
    await service.syncBookingReturnReminderTx(
      {} as never,
      {
        id: randomUUID(),
        holderUserId: randomUUID(),
        startsAt: new Date('2026-12-15T10:00:00.000Z'),
        endsAt: new Date('2026-12-18T10:00:00.000Z'),
        status: 'confirmed',
      },
      now,
    );
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      kind: 'booking_return_due',
      dueAt: new Date('2026-12-17T10:00:00.000Z'),
    });
  });

  it('syncForEventTx, cancelForEventTx, cancelForBookingsTx и extendHorizon пересобирают напоминания', async () => {
    const eventId = randomUUID();
    const orgId = randomUUID();
    const guestId = randomUUID();
    const now = new Date('2026-12-14T10:00:00.000Z');
    const eventRow = {
      id: eventId,
      organizerId: orgId,
      title: 'Ежедневка',
      startsAt: new Date('2026-12-15T10:00:00.000Z'),
      endsAt: new Date('2026-12-15T11:00:00.000Z'),
      timezone: 'Europe/Minsk',
      recurrenceJson: { frequency: 'daily', interval: 1, count: 2 },
      recurrenceUntil: new Date('2026-12-20T00:00:00.000Z'),
      reminderMinutes: [15],
      isCompanyEvent: false,
      visibility: 'default',
      cancelledAt: null,
      attendees: [
        { userId: orgId, rsvpStatus: 'accepted' },
        { userId: guestId, rsvpStatus: 'pending' },
      ],
      exceptions: [],
    };
    const repo = {
      deletePendingForEntity: vi.fn(async () => 2),
      deletePendingForEntities: vi.fn(async () => 1),
      findEventsWithDetails: vi.fn(async () => [eventRow]),
      findActiveRecurringEvents: vi.fn(async () => [eventRow]),
      insertManyIgnoreConflicts: vi.fn(async (rows: unknown[]) => rows.length),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const flags = { isEnabled: vi.fn(async () => true) };
    const service = new CalendarRemindersService(
      repo as never,
      txRunner as never,
      {} as never,
      flags as never,
      { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
    );

    await service.syncForEventTx({} as never, eventId, now);
    expect(repo.deletePendingForEntity).toHaveBeenCalledTimes(1);
    expect(repo.insertManyIgnoreConflicts).toHaveBeenCalledTimes(1);

    await service.cancelForEventTx({} as never, eventId);
    await service.cancelForBookingsTx({} as never, ['b-1']);
    const extended = await service.extendHorizon(now);
    expect(extended.inserted).toBeGreaterThan(0);

    flags.isEnabled.mockResolvedValueOnce(false);
    expect(await service.extendHorizon(now)).toEqual({ inserted: 0 });
  });

  it('CalendarRemindersRepository, Queue и Worker корректно работают без Redis и при NODUS_WORKERS_DISABLED', async () => {
    const prisma = {
      calendarEvent: { findMany: vi.fn(async () => []) },
      resourceBooking: { findMany: vi.fn(async () => []) },
    };
    const tx = {
      calendarReminder: {
        updateMany: vi.fn(async () => ({ count: 1 })),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        createMany: vi.fn(async () => ({ count: 2 })),
      },
      $queryRaw: vi.fn(async () => []),
    };
    const repo = new CalendarRemindersRepository(prisma as never);
    const now = new Date('2026-12-14T10:00:00.000Z');
    await repo.cancelPendingForEntity('e1', tx as never, {
      kind: 'meeting_reminder',
      userId: 'u1',
      occurrenceStart: now,
    });
    await repo.deletePendingForEntity('e1', tx as never, {
      kind: 'meeting_reminder',
      userId: 'u1',
      occurrenceStart: now,
    });
    expect(await repo.cancelPendingForEntities([], 'booking_return_due', tx as never)).toBe(0);
    await repo.cancelPendingForEntities(['b1'], 'booking_return_due', tx as never);
    expect(await repo.deletePendingForEntities([], 'booking_return_due', tx as never)).toBe(0);
    await repo.deletePendingForEntities(['b1'], 'booking_return_due', tx as never);
    expect(await repo.insertManyIgnoreConflicts([], tx as never)).toBe(0);
    await repo.insertManyIgnoreConflicts([{} as never], tx as never);
    await repo.lockDuePending(10, now, tx as never);
    await repo.markStatus([], 'sent', now, tx as never);
    await repo.markStatus(['r1'], 'sent', now, tx as never);
    expect(await repo.findEventsWithDetails([])).toEqual([]);
    await repo.findEventsWithDetails(['e1']);
    await repo.findActiveRecurringEvents(now);
    expect(await repo.findBookingsByIds([])).toEqual([]);
    await repo.findBookingsByIds(['b1']);

    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const prevDisabled = process.env.NODUS_WORKERS_DISABLED;
    process.env.NODUS_WORKERS_DISABLED = '1';
    try {
      const queue = new CalendarRemindersQueue(logger as never);
      await queue.onModuleInit();
      await queue.onModuleDestroy();
      const worker = new CalendarRemindersWorker({} as never, logger as never);
      worker.onModuleInit();
      await worker.onModuleDestroy();
    } finally {
      if (prevDisabled === undefined) delete process.env.NODUS_WORKERS_DISABLED;
      else process.env.NODUS_WORKERS_DISABLED = prevDisabled;
    }
    expect(logger.setContext).toHaveBeenCalledTimes(2);
  });
});
