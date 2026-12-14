import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { MeetingsController } from './meetings.controller.js';
import { MeetingsRepository } from './meetings.repository.js';

/** Тестовые идентификаторы для проверки контроллера и репозитория встреч. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const EVENT_ID = '00000000-0000-4000-8000-000000000101';
const TAIL_ID = '00000000-0000-4000-8000-000000000102';
const CONV_ID = '00000000-0000-4000-8000-000000000201';
const EX_ID = '00000000-0000-4000-8000-000000000301';

/** Фабрика тестового авторизованного пользователя. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Сотрудник',
  permissions: [],
});

describe('MeetingsController', () => {
  it('делегирует все 10 маршрутов /calendar/* в соответствующие сервисы', async () => {
    const meetings = { create: vi.fn(), cancel: vi.fn(), respond: vi.fn(), openChat: vi.fn() };
    const updates = { update: vi.fn() };
    const query = {
      list: vi.fn(),
      taskDeadlines: vi.fn(),
      birthdays: vi.fn(),
      getById: vi.fn(),
    };
    const availability = { check: vi.fn() };
    const counters = { getCounters: vi.fn(), listInvitations: vi.fn() };
    const ctrl = new MeetingsController(
      meetings as never,
      updates as never,
      query as never,
      availability as never,
      counters as never,
    );
    const user = makeUser();

    await ctrl.getCounters(user);
    await ctrl.listInvitations(user);
    await ctrl.list({ from: 'a', to: 'b', view: 'week' } as never, user);
    await ctrl.create({} as never, user);
    await ctrl.checkAvailability({} as never, user);
    await ctrl.taskDeadlines({ from: 'a', to: 'b' }, user);
    await ctrl.birthdays({ from: 'a', to: 'b' }, user);
    await ctrl.getById(EVENT_ID, { occurrenceStart: '2030-05-01T07:00:00.000Z' }, user);
    await ctrl.update(EVENT_ID, {} as never, user);
    await ctrl.cancel(EVENT_ID, { scope: 'all' } as never, user);
    await ctrl.respond(EVENT_ID, { status: 'accepted' } as never, user);
    await ctrl.openChat(EVENT_ID, { occurrenceStart: '2030-05-01T07:00:00.000Z' }, user);

    expect(counters.getCounters).toHaveBeenCalledWith(user);
    expect(counters.listInvitations).toHaveBeenCalledWith(user);
    expect(query.list).toHaveBeenCalledTimes(1);
    expect(meetings.create).toHaveBeenCalledTimes(1);
    expect(availability.check).toHaveBeenCalledTimes(1);
    expect(query.taskDeadlines).toHaveBeenCalledTimes(1);
    expect(query.birthdays).toHaveBeenCalledTimes(1);
    expect(query.getById).toHaveBeenCalledWith(user, EVENT_ID, '2030-05-01T07:00:00.000Z');
    expect(updates.update).toHaveBeenCalledWith(user, EVENT_ID, {});
    expect(meetings.cancel).toHaveBeenCalledWith(user, EVENT_ID, { scope: 'all' });
    expect(meetings.respond).toHaveBeenCalledWith(user, EVENT_ID, { status: 'accepted' });
    expect(meetings.openChat).toHaveBeenCalledWith(user, EVENT_ID, {
      occurrenceStart: '2030-05-01T07:00:00.000Z',
    });
  });
});

describe('MeetingsRepository', () => {
  it('выполняет выборки, блокировки, исключения, RSVP и привязку чата серии', async () => {
    const prisma = {
      calendarEvent: {
        findUnique: vi.fn().mockResolvedValue({ id: EVENT_ID, attendees: [], exceptions: [] }),
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue({ conversationId: CONV_ID }),
      },
      resourceBooking: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const tx = {
      calendarEvent: {
        findUnique: vi.fn().mockResolvedValue({ id: EVENT_ID, attendees: [], exceptions: [] }),
        create: vi.fn().mockResolvedValue({ id: EVENT_ID }),
        update: vi.fn().mockResolvedValue({ id: EVENT_ID }),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      calendarEventAttendee: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        upsert: vi.fn().mockResolvedValue({}),
      },
      calendarEventException: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        upsert: vi.fn().mockResolvedValue({ id: EX_ID }),
        update: vi.fn().mockResolvedValue({ id: EX_ID }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      resourceBooking: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: EVENT_ID, override_rsvp_json: {} }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
    };

    const repo = new MeetingsRepository(prisma as never);
    const now = new Date('2030-05-01T07:00:00.000Z');
    const later = new Date('2030-05-02T07:00:00.000Z');

    await repo.findById(EVENT_ID);
    expect(await repo.lockEventForUpdate(EVENT_ID, tx as never)).toEqual({
      id: EVENT_ID,
      override_rsvp_json: {},
    });
    expect(await repo.findInWindow(now, later, { userIds: [], includeCompany: false })).toEqual([]);
    await repo.findInWindow(now, later, { userIds: [USER_ID], includeCompany: true });
    await repo.createEvent(
      { id: EVENT_ID } as never,
      [{ eventId: EVENT_ID, userId: USER_ID, rsvpStatus: 'accepted' }],
      tx as never,
    );
    await repo.updateEvent(EVENT_ID, { title: 'Новое' }, tx as never);
    await repo.replaceAttendees(
      EVENT_ID,
      [{ eventId: EVENT_ID, userId: USER_ID, rsvpStatus: 'accepted' }],
      tx as never,
    );
    await repo.upsertAttendee(
      EVENT_ID,
      USER_ID,
      { rsvpStatus: 'accepted', rsvpComment: null, respondedAt: now },
      tx as never,
    );
    await repo.clearExceptionRsvps(EVENT_ID, tx as never, now);
    await repo.upsertException(EVENT_ID, now, {} as never, {}, tx as never);
    await repo.lockExceptionForRsvp(EVENT_ID, now, EX_ID, tx as never);
    await repo.updateExceptionRsvpJson(EX_ID, {}, tx as never);
    await repo.moveExceptionsToEvent(EVENT_ID, TAIL_ID, now, tx as never);
    await repo.deleteExceptions(EVENT_ID, tx as never, now);
    expect(await repo.findSeriesConversationId(EVENT_ID, null)).toBe(CONV_ID);
    await repo.attachSeriesConversation(EVENT_ID, null, CONV_ID, tx as never);
    expect(await repo.findBookingsByEventIds([])).toEqual([]);
    await repo.findBookingsByEventIds([EVENT_ID], tx as never);

    expect(tx.calendarEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.calendarEvent.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.calendarEventException.deleteMany).toHaveBeenCalledTimes(1);
  });
});
