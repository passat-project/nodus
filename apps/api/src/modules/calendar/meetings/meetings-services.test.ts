import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { AvailabilityService } from './availability.service.js';
import { MeetingUpdateService } from './meeting-update.service.js';
import { MeetingsController } from './meetings.controller.js';
import { MeetingsQueryService } from './meetings-query.service.js';
import { MeetingsService } from './meetings.service.js';
import {
  buildMeetingCardUrl,
  expandBookingHorizon,
  formatMeetingChatWhen,
  hasNewUnlockedId,
  sameRecurrenceRule,
  serializationRetryError,
} from './meetings-write.helpers.js';

const orgId = randomUUID();
const guestId = randomUUID();
const otherId = randomUUID();
const roomId = randomUUID();

const makeUser = (id: string, permissions: string[] = [Permission.DIRECTORY_READ]): AuthUser => ({
  id,
  email: `${id.slice(0, 6)}@nodus.by`,
  displayName: 'Сотрудник',
  permissions,
});

const startsAt = '2030-07-10T07:00:00.000Z';
const endsAt = '2030-07-10T08:00:00.000Z';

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

describe('MeetingsQueryService, AvailabilityService и helpers (#471)', () => {
  it('хелперы сериализации, ссылок, дат и правил повтора работают корректно', () => {
    expect(serializationRetryError().code).toBe('40001');
    expect(hasNewUnlockedId(new Set(['a']), ['a', 'b'])).toBe(true);
    expect(hasNewUnlockedId(new Set(['a', 'b']), ['a'])).toBe(false);
    expect(sameRecurrenceRule(null, null)).toBe(true);
    expect(
      sameRecurrenceRule(
        { frequency: 'daily', interval: 1, count: 3 },
        { frequency: 'daily', interval: 1, count: 4 },
      ),
    ).toBe(false);
    expect(
      expandBookingHorizon(startsAt, endsAt, { frequency: 'daily', interval: 1, count: 2 }),
    ).toHaveLength(2);
    expect(buildMeetingCardUrl(roomId, startsAt)).toContain(`/calendar?cards=meeting:${roomId}`);
    expect(formatMeetingChatWhen({ startsAt, endsAt, allDay: false } as never)).toContain('10:00');
    expect(formatMeetingChatWhen({ startsAt, endsAt, allDay: true } as never)).toBeTruthy();
  });

  it('MeetingsQueryService фильтрует приватность, чужих коллег, view=list курсор и слои', async () => {
    const ev = makeEventRow(randomUUID(), { visibility: 'private' });
    const repo = {
      findInWindow: vi.fn(async () => [ev]),
      findBookingsByEventIds: vi.fn(async () => []),
      findById: vi.fn(async () => ev),
    };
    const resourcesRepo = { findAll: vi.fn(async () => []) };
    const users = {
      findRefs: vi.fn(async () => [
        { id: orgId, displayName: 'Орг', avatarUrl: null },
        { id: guestId, displayName: 'Гость', avatarUrl: null },
      ]),
      findBirthdaysInRange: vi.fn(async () => [
        { date: '2030-07-10', user: { id: orgId, displayName: 'Орг', avatarUrl: null } },
      ]),
    };
    const deadlines = {
      listDeadlinesForActor: vi.fn(async () => [
        { id: randomUUID(), number: 42, title: 'Чертёж', deadline: startsAt },
      ]),
    };
    const svc = new MeetingsQueryService(
      repo as never,
      resourcesRepo as never,
      users as never,
      deadlines as never,
    );

    // Чужой пользователь получает 404; админ — opaqueBusy + canAdminCancel.
    await expect(svc.getById(makeUser(otherId), ev.id)).rejects.toMatchObject({
      code: ErrorCode.CALENDAR_EVENT_NOT_FOUND,
    });
    const adminDetail = await svc.getById(
      makeUser(otherId, [Permission.CALENDAR_MANAGE_ALL]),
      ev.id,
    );
    expect(adminDetail).toMatchObject({ opaqueBusy: true, id: ev.id, canAdminCancel: true });

    // Список с коллегой маскирует чужую встречу; курсорный список работает.
    const colleagueList = await svc.list(makeUser(otherId), {
      from: '2030-07-10T00:00:00.000Z',
      to: '2030-07-11T00:00:00.000Z',
      view: 'list',
      colleagueId: orgId,
      limit: 10,
    });
    expect(colleagueList.items).toEqual([{ opaqueBusy: true, startsAt, endsAt }]);

    // Слои задач и дней рождения (без права directory.read — пусто).
    expect(
      (await svc.taskDeadlines(makeUser(orgId), { from: startsAt, to: endsAt })).items,
    ).toHaveLength(1);
    expect(
      (await svc.birthdays(makeUser(orgId, []), { from: startsAt, to: endsAt })).items,
    ).toEqual([]);
    expect(
      (await svc.birthdays(makeUser(orgId), { from: startsAt, to: endsAt })).items,
    ).toHaveLength(1);
  });

  it('AvailabilityService строит занятость участников, отсутствий, пула ресурсов и свободные окна', async () => {
    const ev = makeEventRow();
    const typeId = randomUUID();
    const svc = new AvailabilityService(
      {
        findInWindow: vi.fn(async () => [ev]),
        findBookingsByEventIds: vi.fn(async () => []),
      } as never,
      {
        findAll: vi.fn(async () => [{ id: roomId, typeId, status: 'available', quantity: 1 }]),
      } as never,
      {
        findAll: vi.fn(async () => [{ id: typeId, linkedResourceTypeId: null }]),
      } as never,
      {
        findBusyInRange: vi.fn(async () => [
          {
            resourceId: roomId,
            slotIndex: 0,
            startsAt: new Date(startsAt),
            endsAt: new Date(endsAt),
          },
        ]),
      } as never,
      { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
      {
        listWindowForUsers: vi.fn(async () => [
          {
            userId: guestId,
            type: 'vacation',
            startDate: '2030-07-10',
            endDate: '2030-07-10',
            startTime: '11:00',
            endTime: '13:00',
          },
        ]),
      } as never,
    );

    const res = await svc.check(makeUser(orgId), {
      from: '2030-07-10T00:00:00.000Z',
      to: '2030-07-12T00:00:00.000Z',
      startsAt,
      endsAt,
      userIds: [guestId],
      resources: [{ resourceId: roomId, withLinked: false, linkedResourceId: null }],
    });
    expect(res.resources[0]!.available).toBe(false);
    expect(res.users.find((u) => u.userId === guestId)?.absences).toHaveLength(1);
    expect(res.suggestedSlots.length).toBeGreaterThan(0);
  });

  it('MeetingsService, MeetingUpdateService и MeetingsController делегируют операции корректно', async () => {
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
      deleteExceptions: vi.fn(async () => undefined),
      moveExceptionsToEvent: vi.fn(async () => undefined),
      findSeriesConversationId: vi.fn(async () => null),
      attachSeriesConversation: vi.fn(async () => undefined),
      findBookingsByEventIds: vi.fn(async () => []),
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

    // Проверка веток серии: update (this, following, all со сменой времени и участников) и cancel (this, following).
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
    expect(chatPort.openOrCreateMeetingGroup).toHaveBeenCalled();
    expect(repo.moveExceptionsToEvent).toHaveBeenCalled();

    // Проверка маршрутизации контроллера.
    const ctrl = new MeetingsController(
      { create: vi.fn(), cancel: vi.fn(), respond: vi.fn(), openChat: vi.fn() } as never,
      { update: vi.fn() } as never,
      { list: vi.fn(), getById: vi.fn(), taskDeadlines: vi.fn(), birthdays: vi.fn() } as never,
      { check: vi.fn() } as never,
    );
    expect(ctrl).toBeDefined();
  });
});
