import { describe, expect, it } from 'vitest';

import { computeMeetingAccessRevoked } from './meeting-access-revoked.helper.js';
import type { CalendarEventWithRelations } from './meetings.repository.js';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222201';
const MASTER_U = '22222222-2222-4222-8222-222222222202';
const HEAD_ONLY_U = '22222222-2222-4222-8222-222222222203';
const TAIL_ONLY_U = '22222222-2222-4222-8222-222222222204';

function makeEvent(
  exceptions: Array<{
    occurrenceStart: Date;
    overrideAttendeeIds: string[];
    isCancelled?: boolean;
  }>,
): CalendarEventWithRelations {
  return {
    id: EVENT_ID,
    organizerId: ORG,
    isCompanyEvent: false,
    visibility: 'private',
    attendees: [{ userId: ORG }, { userId: MASTER_U }],
    exceptions: exceptions.map((ex) => ({
      occurrenceStart: ex.occurrenceStart,
      isCancelled: ex.isCancelled ?? false,
      overrideAttendeesSet: true,
      overrideAttendeeIds: ex.overrideAttendeeIds,
    })),
  } as unknown as CalendarEventWithRelations;
}

describe('computeMeetingAccessRevoked: исключения повторяющихся серий (#1918)', () => {
  it('scope=all + timeOrRuleChanged: очищает разовых участников удаляемых исключений', () => {
    const event = makeEvent([
      {
        occurrenceStart: new Date('2026-12-28T09:00:00Z'),
        overrideAttendeeIds: [MASTER_U, TAIL_ONLY_U],
      },
    ]);

    const res = computeMeetingAccessRevoked({
      event,
      single: false,
      split: false,
      timeOrRuleChanged: true,
      stampDate: new Date('2026-12-28T09:00:00Z'),
      oldAudience: new Set([ORG, MASTER_U]),
      nextAttendeeIds: [MASTER_U],
      nextIsCompanyEvent: false,
      nextVisibility: 'private',
    });

    expect(res).toEqual({
      eventId: EVENT_ID,
      removedUserIds: [TAIL_ONLY_U],
    });
  });

  it('scope=following (split=true): очищает по исходному event.id пользователей только из исключений >= stampDate', () => {
    const event = makeEvent([
      { occurrenceStart: new Date('2026-12-28T09:00:00Z'), overrideAttendeeIds: [HEAD_ONLY_U] },
      {
        occurrenceStart: new Date('2026-12-29T09:00:00Z'),
        overrideAttendeeIds: [TAIL_ONLY_U, HEAD_ONLY_U, MASTER_U],
      },
    ]);

    const res = computeMeetingAccessRevoked({
      event,
      single: false,
      split: true,
      timeOrRuleChanged: false,
      stampDate: new Date('2026-12-29T09:00:00Z'),
      oldAudience: new Set([ORG, MASTER_U]),
      nextAttendeeIds: [MASTER_U],
      nextIsCompanyEvent: false,
      nextVisibility: 'private',
    });

    // MASTER_U есть в мастере, HEAD_ONLY_U остался в исключении < stampDate, потерял доступ только TAIL_ONLY_U.
    expect(res).toEqual({
      eventId: EVENT_ID,
      removedUserIds: [TAIL_ONLY_U],
    });
  });
});
