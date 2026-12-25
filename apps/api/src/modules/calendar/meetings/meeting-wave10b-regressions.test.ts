import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, ErrorCode, meetingBusySchema, type AuthUser } from '@nodus/contracts';

import { openMeetingSeriesChat } from './meeting-chat.helper.js';
import {
  applyExceptionsToBookingOccurrences,
  detachLinkedResourceFromMeetingsTx,
} from './meeting-resources-linked.helper.js';
import { parseMergedMeetingBody } from './meeting-update.helpers.js';

const U_ORG = '00000000-0000-4000-8000-000000000001';
const U_A = '00000000-0000-4000-8000-000000000002';
const U_B = '00000000-0000-4000-8000-000000000003';
const EV_ID = '00000000-0000-4000-8000-000000000101';
const RES_A = '00000000-0000-4000-8000-000000000201';
const RES_B = '00000000-0000-4000-8000-000000000202';
const RES_DRV = '00000000-0000-4000-8000-000000000203';
const orgUser: AuthUser = { id: U_ORG, email: 'org@t', displayName: 'Орг', permissions: [] };

describe('Meetings Wave 10B regressions', () => {
  it('openMeetingSeriesChat запрещает приватное/суженное исключение и строит чат по мастер-заголовку', async () => {
    const occStart = new Date('2026-12-26T09:00:00.000Z');
    const baseEvent = {
      id: EV_ID,
      organizerId: U_ORG,
      title: 'Еженедельная планёрка',
      description: null,
      startsAt: occStart,
      endsAt: new Date('2026-12-26T10:00:00.000Z'),
      allDay: false,
      timezone: 'Europe/Minsk',
      recurrenceJson: { frequency: 'weekly', interval: 1 },
      recurrenceUntil: null,
      seriesRootId: null,
      conversationId: null,
      isCompanyEvent: false,
      visibility: 'default',
      reminderMinutes: [15],
      resourcesJson: [],
      cancelledAt: null,
      attendees: [
        { userId: U_ORG, rsvpStatus: 'accepted', rsvpComment: null },
        { userId: U_A, rsvpStatus: 'accepted', rsvpComment: null },
        { userId: U_B, rsvpStatus: 'accepted', rsvpComment: null },
      ],
      exceptions: [
        {
          id: 'ex-1',
          occurrenceStart: occStart,
          isCancelled: false,
          overrideTitle: 'Секретная тема дня',
          overrideDescription: null,
          overrideDescriptionSet: false,
          overrideAllDay: null,
          overrideStartsAt: null,
          overrideEndsAt: null,
          overrideVisibility: 'private',
          overrideIsCompanyEvent: null,
          overrideReminderMinutes: [],
          overrideRemindersSet: false,
          overrideAttendeeIds: [U_A],
          overrideAttendeesSet: true,
          overrideResourcesJson: null,
          overrideRsvpJson: {},
          skippedResourceIds: [],
          detachedResourceIds: [],
        },
      ],
    };

    const meetingChat = { openOrCreateMeetingGroup: vi.fn() };
    await expect(
      openMeetingSeriesChat(
        {
          repo: { findById: vi.fn().mockResolvedValue(baseEvent) } as never,
          txRunner: { run: vi.fn() } as never,
          meetingChat: meetingChat as never,
        },
        orgUser,
        EV_ID,
        { occurrenceStart: occStart.toISOString() },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    const renamedEvent = {
      ...baseEvent,
      exceptions: [
        {
          ...baseEvent.exceptions[0]!,
          overrideVisibility: null,
          overrideAttendeesSet: false,
          overrideTitle: 'Особый заголовок дня',
        },
      ],
    };
    meetingChat.openOrCreateMeetingGroup.mockResolvedValue({ id: 'conv-1' });
    await openMeetingSeriesChat(
      {
        repo: {
          findById: vi.fn().mockResolvedValue(renamedEvent),
          findSeriesConversationId: vi.fn().mockResolvedValue(null),
        } as never,
        txRunner: { run: vi.fn() } as never,
        meetingChat: meetingChat as never,
      },
      orgUser,
      EV_ID,
      { occurrenceStart: occStart.toISOString() },
    );
    expect(meetingChat.openOrCreateMeetingGroup).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Еженедельная планёрка' }),
    );
  });

  it('parseMergedMeetingBody сохраняет >30 RSVP события компании и берёт базу из мастера при scope=all', () => {
    const manyAttendees = Array.from({ length: 35 }, (_, i) => ({
      userId: `00000000-0000-4000-8000-${String(i + 10).padStart(12, '0')}`,
      rsvpStatus: 'accepted',
      rsvpComment: null,
      respondedAt: null,
    }));
    const masterEvent = {
      id: EV_ID,
      organizerId: U_ORG,
      title: 'Общее собрание',
      description: 'База',
      startsAt: new Date('2026-12-26T09:00:00.000Z'),
      endsAt: new Date('2026-12-26T10:00:00.000Z'),
      allDay: false,
      recurrenceJson: null,
      isCompanyEvent: true,
      visibility: 'default',
      reminderMinutes: [15],
      resourcesJson: [
        { resourceId: RES_A, withLinked: false, linkedResourceId: null, customFields: {} },
      ],
      attendees: manyAttendees,
    };
    const merged = parseMergedMeetingBody(
      {
        title: 'Разовый заголовок',
        description: 'Разовое описание',
        startsAt: '2026-12-26T09:00:00.000Z',
        endsAt: '2026-12-26T10:00:00.000Z',
        allDay: false,
        recurrence: null,
        isCompanyEvent: true,
        visibility: 'default',
        reminderMinutes: [15],
        attendees: [{ userId: U_A, status: 'accepted', comment: null }],
        resources: [],
      } as never,
      U_ORG,
      { description: 'Обновлено' },
      false,
      masterEvent as never,
    );
    expect(merged.title).toBe('Общее собрание');
    expect(merged.attendeeIds).toHaveLength(35);
    expect(merged.resources).toHaveLength(1);
  });

  it('applyExceptionsToBookingOccurrences, detachLinkedResourceFromMeetingsTx и meetingBusySchema работают согласованно', async () => {
    const occ1 = '2026-12-26T09:00:00.000Z';
    const occ2 = '2026-12-27T09:00:00.000Z';
    const out = applyExceptionsToBookingOccurrences(
      [
        { occurrenceStart: occ1, period: { startsAt: occ1, endsAt: '2026-12-26T10:00:00.000Z' } },
        { occurrenceStart: occ2, period: { startsAt: occ2, endsAt: '2026-12-27T10:00:00.000Z' } },
      ],
      [
        {
          occurrenceStart: new Date(occ2),
          isCancelled: false,
          overrideStartsAt: null,
          overrideEndsAt: null,
          overrideTitle: 'Личное',
          overrideVisibility: 'private',
          overrideResourcesJson: [
            { resourceId: RES_A, withLinked: false, linkedResourceId: null, customFields: {} },
            { resourceId: RES_B, withLinked: false, linkedResourceId: null, customFields: {} },
          ],
          detachedResourceIds: [RES_A],
        },
      ] as never,
      {
        title: 'Серия',
        visibility: 'default',
        resources: [
          { resourceId: RES_A, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
    );
    expect(out[1]).toMatchObject({
      visibility: 'private',
      title: 'Личное',
      resources: [expect.objectContaining({ resourceId: RES_B })],
    });

    const updateEvent = vi.fn().mockResolvedValue(undefined);
    const emitDetach = vi.fn().mockResolvedValue(undefined);
    await detachLinkedResourceFromMeetingsTx(
      {
        lockEventsForUpdate: vi.fn().mockResolvedValue(undefined),
        findById: vi.fn().mockResolvedValue({
          id: EV_ID,
          organizerId: U_ORG,
          isCompanyEvent: false,
          cancelledAt: null,
          resourcesJson: [
            { resourceId: RES_A, withLinked: true, linkedResourceId: RES_DRV, customFields: {} },
          ],
          attendees: [{ userId: U_ORG }],
          exceptions: [],
        }),
        updateEvent,
        upsertException: vi.fn(),
      } as never,
      { emit: emitDetach } as never,
      {} as never,
      {
        archivedLinkedResourceId: RES_DRV,
        bookings: [{ eventId: EV_ID, resourceId: RES_A, startsAt: new Date(occ1) }],
        actorId: U_ORG,
      },
    );
    expect(updateEvent).toHaveBeenCalledWith(
      EV_ID,
      {
        resourcesJson: [
          { resourceId: RES_A, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
      expect.anything(),
    );
    expect(emitDetach).toHaveBeenCalledWith(
      expect.anything(),
      CALENDAR_EVENTS.EVENT_CHANGED,
      expect.objectContaining({ eventId: EV_ID }),
      expect.anything(),
    );

    const busy = meetingBusySchema.parse({
      opaqueBusy: true,
      id: EV_ID,
      occurrenceStart: occ1,
      repeating: true,
      startsAt: '2026-12-26T12:00:00.000Z',
      endsAt: '2026-12-26T13:00:00.000Z',
      canAdminCancel: true,
    });
    expect(busy.occurrenceStart).toBe(occ1);
    expect(busy.repeating).toBe(true);
  });
});
