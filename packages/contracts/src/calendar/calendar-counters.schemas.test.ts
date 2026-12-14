import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import {
  calendarCountersSchema,
  calendarInvitationsResponseSchema,
  resourceApprovalRequestsResponseSchema,
} from './calendar-counters.schemas.js';

describe('calendar-counters.schemas (#1495)', () => {
  it('валидирует счётчики модуля Календарь, приглашения и заявки на ресурсы', () => {
    const counters = calendarCountersSchema.parse({
      buckets: { urgent: 0, important: 2, normal: 3, quiet: 0 },
      invitations: { urgent: 0, important: 1, normal: 2, quiet: 0 },
      requests: { urgent: 0, important: 1, normal: 1, quiet: 0 },
      canReviewRequests: true,
    });
    expect(counters.buckets.important).toBe(2);

    const inv = calendarInvitationsResponseSchema.parse({
      items: [
        {
          eventId: randomUUID(),
          occurrenceStart: '2026-12-15T09:00:00.000Z',
          title: 'Планёрка ГИПов',
          startsAt: '2026-12-15T09:00:00.000Z',
          endsAt: '2026-12-15T10:00:00.000Z',
          allDay: false,
          visibility: 'default',
          repeating: true,
          recurrence: { frequency: 'weekly', interval: 1 },
          organizer: { id: randomUUID(), displayName: 'Иван Петров', avatarUrl: null },
          attendeesCount: 4,
          resourceNames: ['Переговорная №1'],
          urgent: true,
        },
      ],
    });
    expect(inv.items).toHaveLength(1);

    const req = resourceApprovalRequestsResponseSchema.parse({
      items: [],
      canReview: false,
    });
    expect(req.canReview).toBe(false);
  });

  it('отклоняет лишние поля в strict-схеме счётчиков', () => {
    expect(() =>
      calendarCountersSchema.parse({
        buckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        invitations: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        requests: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        canReviewRequests: false,
        extra: 1,
      }),
    ).toThrow();
  });
});
