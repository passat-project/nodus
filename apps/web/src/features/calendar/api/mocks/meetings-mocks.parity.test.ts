import {
  listMeetingsResponseSchema,
  meetingAvailabilitySchema,
  meetingDetailSchema,
  type CreateMeetingBody,
} from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { tripFields } from '../../../../shared/mocks/data/calendar.js';
import { userIds, userRef } from '../../../../shared/mocks/data/users.js';
import { mockAvailability } from './meetings-mock-availability.js';
import { MeetingsMockStore } from './meetings-mock-store.js';
import { MOCK_RESOURCE_IDS as resources, ResourcesMockStore } from './resources-mock-store.js';

const owner = { ...userRef(userIds.klimovich), canManageAll: true, canManageWorkflow: false };
const guest = { ...userRef(userIds.polomar), canManageAll: false, canManageWorkflow: false };
const outside = { ...guest, ...userRef(userIds.voronina) };
const start = '2027-03-01T08:00:00.000Z';
const end = '2027-03-01T09:00:00.000Z';
const range = {
  from: '2027-03-01T00:00:00.000Z',
  to: '2027-03-06T00:00:00.000Z',
  view: 'week' as const,
};
const room = {
  resourceId: resources.confHall11,
  withLinked: false,
  linkedResourceId: null,
  customFields: {},
};
const car = {
  resourceId: resources.skoda,
  withLinked: true,
  linkedResourceId: null,
  customFields: { [tripFields[0].id]: 'Минск' },
};
const body: CreateMeetingBody = {
  title: 'Совещание',
  description: null,
  startsAt: start,
  endsAt: end,
  allDay: false,
  recurrence: null,
  isCompanyEvent: false,
  visibility: 'default',
  reminderMinutes: [15],
  attendeeIds: [guest.id],
  resources: [room, car],
};

describe('Календарь и ресурсы на одном наборе данных', () => {
  it('добавляет обе брони пары в Гант, при конфликте не оставляет ни зала, ни встречи', () => {
    const store = new MeetingsMockStore(new ResourcesMockStore());
    const event = store.create(owner, { ...body, resources: [car] });
    expect(meetingDetailSchema.parse(event)).toEqual(event);
    expect(event.resources[0]?.linkedChildBooking?.resourceId).toBe(resources.driverMain);
    expect(() => store.create(owner, body)).toThrow();
    expect(store.resources.listBookings(owner, range.from, range.to).map((b) => b.eventId)).toEqual(
      [event.id, event.id],
    );
    expect(store.list(owner, range).items).toHaveLength(1);
    const second = store.create(owner, { ...body, resources: [room] });
    store.resources.cancelBooking(owner, second.resources[0]!.bookingId!);
    expect(store.detail(owner, second.id)).toMatchObject({ resources: [{ status: 'cancelled' }] });
    store.cancel(owner, event.id, { scope: 'this', occurrenceStart: start });
    expect(store.resources.listBookings(owner, range.from, range.to)).toEqual([]);
  });

  it('скрывает личное, не раскрывает тему через поиск или полосу, показывает приглашение и ответ', () => {
    const store = new MeetingsMockStore(new ResourcesMockStore());
    const event = store.create(owner, { ...body, visibility: 'private' });
    const colleague = { ...range, colleagueId: owner.id };
    expect(listMeetingsResponseSchema.parse(store.list(outside, colleague)).items).toEqual([
      { opaqueBusy: true, startsAt: start, endsAt: end },
    ]);
    expect(store.list(outside, { ...colleague, search: 'Совещание' }).items).toEqual([]);
    expect(() => store.detail(outside, event.id)).toThrow();
    const admin = { ...outside, canManageAll: true };
    expect(listMeetingsResponseSchema.parse(store.list(admin, colleague)).items).toEqual([
      {
        id: event.id,
        opaqueBusy: true,
        occurrenceStart: start,
        repeating: false,
        startsAt: start,
        endsAt: end,
        canAdminCancel: true,
      },
    ]);
    expect(meetingDetailSchema.parse(store.detail(admin, event.id))).toEqual({
      id: event.id,
      opaqueBusy: true,
      occurrenceStart: start,
      repeating: false,
      startsAt: start,
      endsAt: end,
      canAdminCancel: true,
    });
    expect(store.list(guest, range).items[0]).toMatchObject({ rsvpStatus: 'pending' });
    const q = { ...range, startsAt: start, endsAt: end, resources: [room], userIds: [guest.id] };
    const info = meetingAvailabilitySchema.parse(mockAvailability(store, outside, q));
    expect(info.users[1]?.busy).toEqual([{ startsAt: start, endsAt: end }]);
    expect(info.resources[0]?.available).toBe(false);
    expect(
      mockAvailability(store, owner, {
        ...q,
        excludeEventId: event.id,
        excludeOccurrenceStart: start,
      }).resources[0]?.available,
    ).toBe(true);
    store.respond(guest, event.id, {
      scope: 'this',
      occurrenceStart: start,
      status: 'declined',
      comment: 'Выезд',
    });
    expect(store.detail(owner, event.id)).toMatchObject({
      attendees: [{}, { status: 'declined', comment: 'Выезд' }],
    });
    expect(mockAvailability(store, owner, q).users[1]?.busy).toEqual([]);
    expect(() => store.create(guest, { ...body, isCompanyEvent: true })).toThrow();
  });

  it('правка одного дня, затем хвоста серии сохраняет начало и независимые ответы', () => {
    const store = new MeetingsMockStore(new ResourcesMockStore());
    const event = store.create(owner, {
      ...body,
      recurrence: { frequency: 'daily', interval: 1, count: 4 },
    });
    const second = '2027-03-02T08:00:00.000Z';
    store.respond(guest, event.id, { scope: 'this', occurrenceStart: second, status: 'accepted' });
    store.update(owner, event.id, { scope: 'this', occurrenceStart: second, title: 'Отдельная' });
    const following = store.update(owner, event.id, {
      scope: 'following',
      occurrenceStart: '2027-03-03T08:00:00.000Z',
      title: 'Продолжение',
      recurrence: { frequency: 'daily', interval: 1, count: 2 },
    });
    expect(following.id).not.toBe(event.id);
    expect(store.list(guest, range).items).toMatchObject([
      { title: body.title, rsvpStatus: 'pending' },
      { title: 'Отдельная', rsvpStatus: 'accepted' },
      { title: 'Продолжение' },
      { title: 'Продолжение' },
    ]);
    expect(store.resources.listBookings(owner, range.from, range.to)).toHaveLength(12);
    store.cancel(owner, following.id, { scope: 'all', occurrenceStart: following.occurrenceStart });
    expect(store.resources.listBookings(owner, range.from, range.to)).toHaveLength(6);
  });

  it('для приватной повторяющейся встречи отдаёт админу occurrenceStart и repeating при перенесённом дне', () => {
    const store = new MeetingsMockStore(new ResourcesMockStore());
    const admin = { ...outside, canManageAll: true };
    const privateSeries = store.create(owner, {
      ...body,
      visibility: 'private',
      attendeeIds: [],
      recurrence: { frequency: 'daily', interval: 1, count: 2 },
    });
    const secondOccurrence = '2027-03-02T08:00:00.000Z';
    const movedStart = '2027-03-02T11:00:00.000Z';
    const movedEnd = '2027-03-02T12:00:00.000Z';
    store.update(owner, privateSeries.id, {
      scope: 'this',
      occurrenceStart: secondOccurrence,
      startsAt: movedStart,
      endsAt: movedEnd,
    });
    const expected = {
      id: privateSeries.id,
      opaqueBusy: true as const,
      occurrenceStart: secondOccurrence,
      repeating: true,
      startsAt: movedStart,
      endsAt: movedEnd,
      canAdminCancel: true as const,
    };
    expect(
      listMeetingsResponseSchema.parse(store.list(admin, { ...range, colleagueId: owner.id }))
        .items[1],
    ).toEqual(expected);
    expect(
      meetingDetailSchema.parse(store.detail(admin, privateSeries.id, secondOccurrence)),
    ).toEqual(expected);
  });
});
