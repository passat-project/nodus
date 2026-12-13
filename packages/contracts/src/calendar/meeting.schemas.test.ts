import { describe, expect, it } from 'vitest';

import {
  calendarBirthdaysSchema,
  listMeetingsQuerySchema,
  meetingAvailabilityBodySchema,
} from './meeting-query.schemas.js';
import {
  createMeetingBodySchema,
  meetingItemSchema,
  respondMeetingBodySchema,
  updateMeetingBodySchema,
} from './meeting.schemas.js';
import { expandRecurrence } from './recurrence.js';

const room = crypto.randomUUID();
const car = crypto.randomUUID();
const driver = crypto.randomUUID();
const startsAt = '2026-12-02T07:00:00.000Z';
const endsAt = '2026-12-02T08:00:00.000Z';
const resources = [
  { resourceId: room, withLinked: false, linkedResourceId: null, customFields: {} },
  {
    resourceId: car,
    withLinked: true,
    linkedResourceId: driver,
    customFields: { [crypto.randomUUID()]: 'Минск' },
  },
];
const body = {
  startsAt,
  endsAt,
  resources,
  title: 'Собеседование',
  description: null,
  allDay: false,
  meetingUrl: 'https://meet.example.org/x',
  recurrence: null,
  visibility: 'default',
  reminderMinutes: [15],
  projectId: null,
  taskId: null,
  attendeeIds: [driver],
  isCompanyEvent: false,
};

describe('Договорённости календаря встреч', () => {
  it('сохраняет форму пары вместе с залом и не принимает дубли ресурсов, участников и напоминаний', () => {
    expect(createMeetingBodySchema.parse(body)).toEqual(body);
    for (const patch of [
      { resources: [...resources, resources[0]] },
      { resources: [...resources, { ...resources[0], resourceId: driver }] },
      { attendeeIds: [driver, driver] },
      { reminderMinutes: [5, 5] },
      { reminderMinutes: [5, 10, 15, 60] },
      { endsAt: startsAt },
      { visibility: 'private', isCompanyEvent: true },
      { meetingUrl: 'javascript:alert(1)' },
      { meetingUrl: 'file:///test' },
    ])
      expect(createMeetingBodySchema.safeParse({ ...body, ...patch }).success).toBe(false);
  });

  it('для отдельного дня обязательна исходная дата, перенос не разрывает пару границ', () => {
    const target = { scope: 'this', occurrenceStart: startsAt };
    expect(updateMeetingBodySchema.safeParse({ ...target, startsAt }).success).toBe(false);
    expect(updateMeetingBodySchema.safeParse({ ...target, startsAt, endsAt }).success).toBe(true);
    expect(respondMeetingBodySchema.safeParse({ scope: 'this', status: 'declined' }).success).toBe(
      false,
    );
    expect(
      respondMeetingBodySchema.parse({ ...target, status: 'declined', comment: '  Выезд ' })
        .comment,
    ).toBe('Выезд');
  });

  it('ограничивает ширину окон и исключает только точное вхождение', () => {
    const range = { from: startsAt, to: endsAt };
    expect(
      listMeetingsQuerySchema.parse({ ...range, view: 'week', includeMine: 'false' }).includeMine,
    ).toBe(false);
    expect(listMeetingsQuerySchema.safeParse({ ...range, view: 'list', limit: 101 }).success).toBe(
      false,
    );
    expect(
      listMeetingsQuerySchema.safeParse({ ...range, view: 'month', to: '2027-04-01T00:00:00Z' })
        .success,
    ).toBe(false);
    const q = { ...range, startsAt, endsAt, userIds: [driver], resources: [] };
    expect(meetingAvailabilityBodySchema.safeParse(q).success).toBe(true);
    expect(meetingAvailabilityBodySchema.safeParse({ ...q, excludeEventId: room }).success).toBe(
      false,
    );
    expect(
      meetingAvailabilityBodySchema.safeParse({ ...q, to: '2026-12-20T00:00:00Z' }).success,
    ).toBe(false);
  });

  it('не допускает деталей чужой встречи и года рождения даже во вложенной ссылке', () => {
    const busy = { opaqueBusy: true, startsAt, endsAt };
    expect(meetingItemSchema.parse(busy)).toEqual(busy);
    expect(meetingItemSchema.safeParse({ ...busy, title: 'Скрыто' }).success).toBe(false);
    const user = { id: driver, displayName: 'А', avatarUrl: null, birthDate: '1993-12-02' };
    expect(
      calendarBirthdaysSchema.safeParse({ items: [{ date: '2026-12-02', user }] }).success,
    ).toBe(false);
  });

  it('годовые и бесконечные встречи переживают горизонт брони, границы и счётчик соблюдаются', () => {
    const window = { from: '2028-12-02T07:30:00Z', to: '2028-12-03T07:00:00Z' };
    const base = { startsAt, durationMinutes: 60, window };
    for (const frequency of ['yearly', 'monthly', 'daily'] as const) {
      const rule = { frequency, interval: 1 };
      expect(expandRecurrence({ ...base, rule }).occurrences.map((o) => o.startsAt)).toEqual([
        '2028-12-02T07:00:00.000Z',
      ]);
      expect(expandRecurrence({ ...base, rule: { ...rule, count: 2 } }).occurrences).toEqual([]);
    }
  });
});
