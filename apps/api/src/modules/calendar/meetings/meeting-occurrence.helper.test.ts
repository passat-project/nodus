import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  buildMeetingDetailDto,
  buildMeetingResourcesDto,
  canEditMeeting,
  computeTailRecurrenceRule,
  expandEventInWindow,
  resolveTargetOccurrence,
} from './meeting-occurrence.helper.js';
import type { CalendarEventWithRelations } from './meetings.repository.js';

const orgId = randomUUID();
const guestId = randomUUID();
const otherId = randomUUID();
const roomId = randomUUID();

/** Собирает фиктивную запись встречи из БД для чистых unit-тестов. */
function makeEvent(
  overrides: Partial<CalendarEventWithRelations> = {},
): CalendarEventWithRelations {
  const id = randomUUID();
  const now = new Date('2026-12-14T07:00:00.000Z');
  return {
    id,
    organizerId: orgId,
    title: 'Ежедневная планёрка',
    description: 'Повестка',
    startsAt: new Date('2026-12-14T07:00:00.000Z'),
    endsAt: new Date('2026-12-14T08:00:00.000Z'),
    allDay: false,
    timezone: 'Europe/Minsk',
    recurrenceJson: { frequency: 'daily', interval: 1, count: 5 },
    recurrenceUntil: null,
    seriesRootId: null,
    isCompanyEvent: false,
    visibility: 'default',
    reminderMinutes: [15],
    resourcesJson: [
      { resourceId: roomId, withLinked: false, linkedResourceId: null, customFields: {} },
    ],
    conversationId: null,
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    createdAt: now,
    updatedAt: now,
    attendees: [
      { eventId: id, userId: orgId, rsvpStatus: 'accepted', rsvpComment: null, respondedAt: now },
      { eventId: id, userId: guestId, rsvpStatus: 'pending', rsvpComment: null, respondedAt: null },
    ],
    exceptions: [],
    ...overrides,
  };
}

describe('meeting-occurrence.helper (#471)', () => {
  it('пересчитывает остаток count для хвоста серии при разбиении scope=following', () => {
    const event = makeEvent();
    const tail = computeTailRecurrenceRule(
      event,
      { frequency: 'daily', interval: 1, count: 5 },
      '2026-12-16T07:00:00.000Z',
    );
    // До 16 декабря прошли 14 и 15 (2 вхождения), в хвосте остаётся 3.
    expect(tail.count).toBe(3);
  });

  it('подхватывает исключение, перенесённое в окно из-за пределов исходной недели, и применяет skipped/detached', () => {
    const event = makeEvent({
      recurrenceJson: { frequency: 'daily', interval: 1, until: '2026-12-16T23:59:59.000Z' },
      exceptions: [
        {
          id: randomUUID(),
          eventId: 'ev',
          occurrenceStart: new Date('2026-12-15T07:00:00.000Z'),
          isCancelled: false,
          cancelledAt: null,
          cancellationReason: null,
          overrideTitle: 'Перенесённая планёрка',
          overrideDescription: null,
          overrideDescriptionSet: true,
          overrideAllDay: null,
          overrideStartsAt: new Date('2026-12-22T10:00:00.000Z'),
          overrideEndsAt: new Date('2026-12-22T11:00:00.000Z'),
          overrideVisibility: null,
          overrideIsCompanyEvent: null,
          overrideReminderMinutes: [],
          overrideRemindersSet: false,
          overrideAttendeeIds: [],
          overrideAttendeesSet: false,
          overrideResourcesJson: null,
          skippedResourceIds: [roomId],
          detachedResourceIds: [],
          overrideRsvpJson: { [guestId]: { status: 'declined', comment: 'Отпуск' } },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const list = expandEventInWindow(event, {
      from: '2026-12-21T00:00:00.000Z',
      to: '2026-12-23T00:00:00.000Z',
    });
    expect(list).toHaveLength(1);
    expect(list[0]!.title).toBe('Перенесённая планёрка');
    expect(list[0]!.description).toBeNull();
    const resources = buildMeetingResourcesDto(list[0]!, [], new Map([[roomId, 'Зал 11']]));
    expect(resources[0]).toMatchObject({
      resourceId: roomId,
      status: 'skipped',
      resourceName: 'Зал 11',
    });

    // Причину отказа видит организатор и сам участник, но не посторонний участник.
    const users = new Map([
      [orgId, { id: orgId, displayName: 'Организатор', avatarUrl: null }],
      [guestId, { id: guestId, displayName: 'Гость', avatarUrl: null }],
    ]);
    const forOrg = buildMeetingDetailDto(list[0]!, orgId, false, users, 'Удалён', resources);
    expect(forOrg.attendees.find((a) => a.user.id === guestId)?.comment).toBe('Отпуск');
    const forOther = buildMeetingDetailDto(list[0]!, otherId, false, users, 'Удалён', resources);
    expect(forOther.attendees.find((a) => a.user.id === guestId)?.comment).toBeNull();
  });

  it('canEditMeeting запрещает админу редактировать чужую private-встречу', () => {
    expect(canEditMeeting({ organizerId: orgId, visibility: 'private' }, otherId, true)).toBe(
      false,
    );
    expect(canEditMeeting({ organizerId: orgId, visibility: 'default' }, otherId, true)).toBe(true);
    expect(canEditMeeting({ organizerId: orgId, visibility: 'private' }, orgId, false)).toBe(true);
  });

  it('resolveTargetOccurrence без stamp возвращает ближайшее актуальное вхождение', () => {
    const event = makeEvent();
    const target = resolveTargetOccurrence(event, undefined, new Date('2026-12-15T12:00:00.000Z'));
    expect(target?.occurrenceStart).toBe('2026-12-16T07:00:00.000Z');
  });
});
