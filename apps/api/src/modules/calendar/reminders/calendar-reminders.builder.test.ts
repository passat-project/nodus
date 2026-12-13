import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import {
  buildEventReminderRows,
  buildReminderIdempotencyKey,
  validateMeetingReminderRow,
} from './calendar-reminders.builder.js';
import { CalendarRemindersService } from './calendar-reminders.service.js';

describe('CalendarReminders builder & extendHorizon regressions (#471 W2)', () => {
  it('validateMeetingReminderRow отбрасывает усечённый хвост (recurrenceUntil) и устаревший due_at/reminderMinutes', () => {
    const orgId = randomUUID();
    const eventId = randomUUID();
    const occDate = new Date('2026-12-25T10:00:00.000Z');
    const dueAt15 = new Date('2026-12-25T09:45:00.000Z');
    const row = {
      id: 'r-1',
      kind: 'meeting_reminder',
      entity_id: eventId,
      occurrence_start: occDate,
      user_id: orgId,
      due_at: dueAt15,
      idempotency_key: buildReminderIdempotencyKey(
        'meeting_reminder',
        eventId,
        occDate.toISOString(),
        orgId,
        15,
        dueAt15.toISOString(),
      ),
    };
    const baseEvent = {
      id: eventId,
      organizerId: orgId,
      title: 'Серия',
      visibility: 'default',
      isCompanyEvent: false,
      cancelledAt: null,
      recurrenceUntil: new Date('2026-12-24T23:59:59.000Z'),
      reminderMinutes: [15],
      attendees: [{ userId: orgId, rsvpStatus: 'accepted' }],
      exceptions: [],
    };

    // Вхождение выходит за усечённый recurrenceUntil → отбрасывается.
    expect(validateMeetingReminderRow(row, baseEvent as never)).toBeNull();

    // В пределах recurrenceUntil, но reminderMinutes изменили на [30] → старый due_at (15 мин) отбрасывается.
    expect(
      validateMeetingReminderRow(row, {
        ...baseEvent,
        recurrenceUntil: new Date('2026-12-30T00:00:00.000Z'),
        reminderMinutes: [30],
      } as never),
    ).toBeNull();

    // Актуальный recurrenceUntil и совпадающее смещение [15] → валидно.
    expect(
      validateMeetingReminderRow(row, {
        ...baseEvent,
        recurrenceUntil: new Date('2026-12-30T00:00:00.000Z'),
        reminderMinutes: [15],
      } as never),
    ).toMatchObject({ eventId, title: 'Серия' });
  });

  it('buildEventReminderRows сохраняет event.attendees события компании при overrideAttendeesSet и extendHorizon включает overrideRsvpJson', async () => {
    const orgId = randomUUID();
    const seriesReplier = randomUUID();
    const dayReplier = randomUUID();
    const eventId = randomUUID();
    const now = new Date('2026-12-14T10:00:00.000Z');
    const occDate = new Date('2026-12-16T10:00:00.000Z');
    const eventRow = {
      id: eventId,
      organizerId: orgId,
      title: 'Общекорпоративное собрание',
      startsAt: occDate,
      endsAt: new Date('2026-12-16T11:00:00.000Z'),
      timezone: 'Europe/Minsk',
      recurrenceJson: { frequency: 'daily', interval: 1, count: 1 },
      recurrenceUntil: new Date('2026-12-20T00:00:00.000Z'),
      reminderMinutes: [15],
      isCompanyEvent: true,
      visibility: 'default',
      cancelledAt: null,
      attendees: [
        { userId: orgId, rsvpStatus: 'accepted' },
        { userId: seriesReplier, rsvpStatus: 'accepted' },
      ],
      exceptions: [
        {
          occurrenceStart: occDate,
          isCancelled: false,
          overrideStartsAt: null,
          overrideEndsAt: null,
          overrideTitle: 'День с правкой',
          overrideVisibility: null,
          overrideIsCompanyEvent: null,
          overrideRemindersSet: false,
          overrideReminderMinutes: [],
          overrideAttendeesSet: true,
          overrideAttendeeIds: [orgId],
          overrideRsvpJson: { [dayReplier]: { status: 'accepted', comment: null } },
        },
      ],
    };

    const rows = buildEventReminderRows(
      eventRow as never,
      now,
      new Set([orgId, seriesReplier, dayReplier]),
    );
    expect(new Set(rows.map((r) => r.userId))).toEqual(new Set([orgId, seriesReplier, dayReplier]));

    const filterActiveUserIds = vi.fn(async (ids: string[]) => ids);
    const insertedRows: unknown[] = [];
    const repo = {
      findActiveRecurringEvents: vi.fn(async () => [eventRow]),
      insertManyIgnoreConflicts: vi.fn(async (batch: unknown[]) => {
        insertedRows.push(...batch);
        return batch.length;
      }),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const service = new CalendarRemindersService(
      repo as never,
      txRunner as never,
      {} as never,
      { isEnabled: vi.fn(async () => true) } as never,
      { filterActiveUserIds } as never,
    );

    const res = await service.extendHorizon(now);
    expect(res.inserted).toBe(3);
    expect(filterActiveUserIds).toHaveBeenCalledWith(
      expect.arrayContaining([orgId, seriesReplier, dayReplier]),
    );
    expect(insertedRows).toHaveLength(3);
  });
});
