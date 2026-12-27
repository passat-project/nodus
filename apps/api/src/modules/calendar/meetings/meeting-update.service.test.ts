import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { MeetingUpdateService } from './meeting-update.service.js';
import { MeetingsController } from './meetings.controller.js';
import { MeetingsService } from './meetings.service.js';

const orgId = randomUUID();
const guestId = randomUUID();
const otherId = randomUUID();
const startsAt = '2030-07-10T07:00:00.000Z';
const endsAt = '2030-07-10T08:00:00.000Z';

/** Фабрика тестового пользователя с правами. */
const makeUser = (id: string): AuthUser => ({
  id,
  email: `${id.slice(0, 6)}@nodus.by`,
  displayName: 'Сотрудник',
  permissions: [Permission.DIRECTORY_READ],
});

/** Фабрика строки встречи с участниками и исключениями. */
function makeEventRow(id = randomUUID(), extra: Record<string, unknown> = {}) {
  return {
    id,
    organizerId: orgId,
    title: 'Совещание',
    description: 'Повестка',
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
    allDay: false,
    timezone: 'Europe/Minsk',
    recurrenceJson: null,
    recurrenceUntil: null,
    seriesRootId: null,
    isCompanyEvent: false,
    visibility: 'default',
    reminderMinutes: [15],
    resourcesJson: [],
    conversationId: null,
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    attendees: [
      {
        eventId: id,
        userId: orgId,
        rsvpStatus: 'accepted',
        rsvpComment: null,
        respondedAt: new Date(),
      },
      { eventId: id, userId: guestId, rsvpStatus: 'pending', rsvpComment: null, respondedAt: null },
    ],
    exceptions: [],
    ...extra,
  };
}

describe('MeetingsService и MeetingUpdateService (#471)', () => {
  it('выполняет создание, редактирование (this/following/all), RSVP, чат и отмену', async () => {
    const ev = makeEventRow();
    const repo = {
      findById: vi.fn(async () => ev),
      lockEventForUpdate: vi.fn(async () => ({ id: ev.id })),
      createEvent: vi.fn(async () => ev),
      updateEvent: vi.fn(async () => undefined),
      replaceAttendees: vi.fn(async () => undefined),
      upsertAttendee: vi.fn(async () => undefined),
      upsertException: vi.fn(async () => ({})),
      lockExceptionForRsvp: vi.fn(async () => ({ id: randomUUID(), override_rsvp_json: {} })),
      updateExceptionRsvpJson: vi.fn(async () => undefined),
      clearUserRsvpFromExceptions: vi.fn(async () => undefined),
      deleteExceptionForOccurrence: vi.fn(async () => undefined),
      deleteExceptions: vi.fn(async () => undefined),
      moveExceptionsToEvent: vi.fn(async () => undefined),
      findSeriesConversationId: vi.fn(async () => null),
      attachSeriesConversation: vi.fn(async () => undefined),
      findBookingsByEventIds: vi.fn(async () => []),
      findBookingsForWindow: vi.fn(async () => []),
    };
    const query = { getById: vi.fn(async () => ({ id: ev.id, title: ev.title })) };
    const resourceSync = {
      collectLockResourceIds: vi.fn(async () => []),
      releaseForEventTx: vi.fn(async () => undefined),
      reserveForOccurrencesTx: vi.fn(async () => ({ skippedByOccurrence: new Map() })),
    };
    const resourcesRepo = { lockByIdsForUpdate: vi.fn(async () => []) };
    const access = { resolveActor: vi.fn(async () => ({ userId: orgId, canManageAll: false })) };
    const txRunner = {
      run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
      runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    const events = { emit: vi.fn(async () => undefined) };
    const users = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
    const reminders = {
      syncForEventTx: vi.fn(async () => undefined),
      cancelForEventTx: vi.fn(async () => undefined),
    };
    const chatPort = {
      openOrCreateMeetingGroup: vi.fn(async () => ({ id: randomUUID(), type: 'group' })),
    };

    const meetings = new MeetingsService(
      repo as never,
      query as never,
      resourceSync as never,
      resourcesRepo as never,
      access as never,
      txRunner as never,
      events as never,
      users as never,
      reminders as never,
      chatPort as never,
    );
    const updates = new MeetingUpdateService(
      repo as never,
      query as never,
      resourceSync as never,
      resourcesRepo as never,
      access as never,
      txRunner as never,
      events as never,
      users as never,
      reminders as never,
    );

    const org = makeUser(orgId);
    const guest = makeUser(guestId);
    await meetings.create(org, {
      title: 'Встреча',
      description: null,
      startsAt,
      endsAt,
      allDay: false,
      recurrence: null,
      isCompanyEvent: false,
      visibility: 'default',
      reminderMinutes: [15],
      attendeeIds: [guestId],
      resources: [],
    });
    await updates.update(org, ev.id, {
      occurrenceStart: startsAt,
      scope: 'all',
      title: 'Обновлено',
    });
    await meetings.respond(guest, ev.id, {
      occurrenceStart: startsAt,
      scope: 'all',
      status: 'accepted',
    });
    await meetings.openChat(org, ev.id, { occurrenceStart: startsAt });
    await meetings.cancel(org, ev.id, { occurrenceStart: startsAt, scope: 'all', reason: 'Отбой' });

    const seriesEv = makeEventRow(randomUUID(), {
      recurrenceJson: { frequency: 'daily', interval: 1, count: 4 },
      recurrenceUntil: new Date('2030-07-20T00:00:00.000Z'),
    });
    repo.findById.mockResolvedValue(seriesEv);
    const day2 = '2030-07-11T07:00:00.000Z';
    const day2End = '2030-07-11T08:00:00.000Z';
    await updates.update(org, seriesEv.id, {
      occurrenceStart: day2,
      scope: 'this',
      title: 'Особое вхождение',
      startsAt: '2030-07-11T09:00:00.000Z',
      endsAt: '2030-07-11T10:00:00.000Z',
      attendeeIds: [otherId],
      reminderMinutes: [30],
    });
    await updates.update(org, seriesEv.id, {
      occurrenceStart: day2,
      scope: 'following',
      title: 'Хвост серии',
      startsAt: day2,
      endsAt: day2End,
      attendeeIds: [guestId, otherId],
    });
    await updates.update(org, seriesEv.id, {
      occurrenceStart: startsAt,
      scope: 'all',
      startsAt: '2030-07-10T09:00:00.000Z',
      endsAt: '2030-07-10T10:00:00.000Z',
      attendeeIds: [otherId],
      reminderMinutes: [5],
    });
    await meetings.cancel(org, seriesEv.id, {
      occurrenceStart: day2,
      scope: 'this',
      reason: 'Пропуск',
    });
    await meetings.cancel(org, seriesEv.id, {
      occurrenceStart: day2,
      scope: 'following',
      reason: 'Стоп',
    });

    expect(events.emit).toHaveBeenCalled();
    // W2-10-1: при исключении участника (guestId) эмитится calendar.access_revoked (#1918).
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      'calendar.access_revoked',
      expect.objectContaining({
        eventId: seriesEv.id,
        removedUserIds: expect.arrayContaining([guestId]),
      }),
      expect.anything(),
    );
    expect(chatPort.openOrCreateMeetingGroup).toHaveBeenCalled();
    expect(repo.moveExceptionsToEvent).toHaveBeenCalled();

    const ctrl = new MeetingsController(
      { create: vi.fn(), cancel: vi.fn(), respond: vi.fn(), openChat: vi.fn() } as never,
      { update: vi.fn() } as never,
      { list: vi.fn(), getById: vi.fn(), taskDeadlines: vi.fn(), birthdays: vi.fn() } as never,
      { check: vi.fn() } as never,
      { getCounters: vi.fn(), listInvitations: vi.fn() } as never,
    );
    expect(ctrl).toBeDefined();
  });
});
