import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { AvailabilityService } from './availability.service.js';
import { MeetingsQueryService } from './meetings-query.service.js';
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
    // Стык годов (#2078): встреча следующего года показывает полную дату ДД.ММ.ГГГГ.
    expect(
      formatMeetingChatWhen(
        {
          startsAt: '2027-01-15T07:00:00.000Z',
          endsAt: '2027-01-15T08:00:00.000Z',
          allDay: false,
        } as never,
        new Date('2026-12-31T12:00:00.000Z'),
      ),
    ).toBe('15.01.2027, 10:00–11:00');
  });

  it('MeetingsQueryService фильтрует приватность, чужих коллег, view=list курсор и слои', async () => {
    const ev = makeEventRow(randomUUID(), { visibility: 'private' });
    const repo = {
      findInWindow: vi.fn(async () => [ev]),
      findBookingsByEventIds: vi.fn(async () => []),
      findBookingsForWindow: vi.fn(async () => []),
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

    // Список с коллегой: в сетке week маскирует чужую встречу, в курсорном list не включает чужие opaqueBusy.
    const colleagueGrid = await svc.list(makeUser(otherId), {
      from: '2030-07-10T00:00:00.000Z',
      to: '2030-07-11T00:00:00.000Z',
      view: 'week',
      colleagueId: orgId,
    });
    expect(colleagueGrid.items).toEqual([{ opaqueBusy: true, startsAt, endsAt }]);
    const colleagueList = await svc.list(makeUser(otherId), {
      from: '2030-07-10T00:00:00.000Z',
      to: '2030-07-11T00:00:00.000Z',
      view: 'list',
      colleagueId: orgId,
      limit: 10,
    });
    expect(colleagueList.items).toEqual([]);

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

  it('MeetingsQueryService.list находит встречи при ошибочной раскладке (#1807)', async () => {
    const ev = makeEventRow(randomUUID(), { title: 'Совещание по Nodus' });
    const repo = {
      findInWindow: vi.fn(async () => [ev]),
      findBookingsByEventIds: vi.fn(async () => []),
      findBookingsForWindow: vi.fn(async () => []),
    };
    const svc = new MeetingsQueryService(
      repo as never,
      { findAll: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
      { listDeadlinesForActor: vi.fn(async () => []) } as never,
    );

    const byRuToEn = await svc.list(makeUser(orgId), {
      from: '2030-07-01T00:00:00.000Z',
      to: '2030-07-31T00:00:00.000Z',
      view: 'month',
      search: 'тщвгы',
    } as never);
    expect(byRuToEn.items).toHaveLength(1);

    const byEnToRu = await svc.list(makeUser(orgId), {
      from: '2030-07-01T00:00:00.000Z',
      to: '2030-07-31T00:00:00.000Z',
      view: 'month',
      search: 'cjdt',
    } as never);
    expect(byEnToRu.items).toHaveLength(1);
  });
});
