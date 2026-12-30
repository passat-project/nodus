import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { CalendarPrivacyReaderProvider } from '../ports/calendar-privacy-reader.provider.js';
import { CalendarDashboardProvider } from './calendar-dashboard.provider.js';

describe('CalendarDashboardProvider и CalendarPrivacyReaderProvider (#471)', () => {
  it('CalendarPrivacyReaderProvider работает fail-closed при выключенном флаге или отсутствии события', async () => {
    const prisma = {
      calendarEvent: {
        findUnique: vi.fn(async () => ({ visibility: 'default', exceptions: [] })),
        findFirst: vi.fn(async () => null),
      },
    };
    const flags = { isEnabled: vi.fn(async () => false) };
    const reader = new CalendarPrivacyReaderProvider(prisma as never, flags as never);
    expect(await reader.isPrivateEvent(randomUUID())).toBe(true);
    expect(await reader.isPrivateConversation(randomUUID())).toBe(false);
    // При выключенном флаге `calendar` чат приватной встречи всё равно остаётся приватным (fail-closed, ADR-0064).
    prisma.calendarEvent.findFirst.mockResolvedValueOnce({ id: randomUUID() } as never);
    expect(await reader.isPrivateConversation(randomUUID())).toBe(true);

    flags.isEnabled.mockResolvedValue(true);
    expect(await reader.isPrivateEvent(randomUUID())).toBe(false);
    expect(await reader.isPrivateConversation(randomUUID())).toBe(false);

    prisma.calendarEvent.findUnique.mockResolvedValueOnce({
      visibility: 'private',
      exceptions: [],
    });
    expect(await reader.isPrivateEvent(randomUUID())).toBe(true);

    prisma.calendarEvent.findFirst.mockResolvedValueOnce({ id: randomUUID() } as never);
    expect(await reader.isPrivateConversation(randomUUID())).toBe(true);
  });

  it('CalendarDashboardProvider возвращает module_disabled при выключенном флаге и фильтрует declined-встречи', async () => {
    // Фиксируем дневное время (12:00 Минск), чтобы `now + 60s` не улетал на завтра в 23:59.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T09:00:00Z'));
    try {
      const userId = randomUUID();
      const now = new Date();
      const start1 = new Date(now.getTime() + 60_000);
      const end1 = new Date(start1.getTime() + 3_600_000);
      const ev1 = randomUUID();
      const ev2 = randomUUID();

      const meetingsRepo = {
        findInWindow: vi.fn(async () => [
          {
            id: ev1,
            organizerId: randomUUID(),
            title: 'Принятая встреча',
            description: null,
            startsAt: start1,
            endsAt: end1,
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
            createdAt: now,
            updatedAt: now,
            attendees: [
              { eventId: ev1, userId, rsvpStatus: 'pending', rsvpComment: null, respondedAt: null },
            ],
            exceptions: [],
          },
          {
            id: ev2,
            organizerId: randomUUID(),
            title: 'Отклонённая встреча',
            description: null,
            startsAt: start1,
            endsAt: end1,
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
            createdAt: now,
            updatedAt: now,
            attendees: [
              { eventId: ev2, userId, rsvpStatus: 'declined', rsvpComment: null, respondedAt: now },
            ],
            exceptions: [],
          },
        ]),
        findBookingsForWindow: vi.fn(async () => []),
      };
      const bookingsRepo = { findInWindow: vi.fn(async () => []) };
      const resourcesRepo = { findAll: vi.fn(async () => []) };
      const flags = { isEnabled: vi.fn(async () => false) };
      const provider = new CalendarDashboardProvider(
        meetingsRepo as never,
        bookingsRepo as never,
        resourcesRepo as never,
        flags as never,
      );

      const actor = { id: userId, email: 'u@test.by', displayName: 'Тест', permissions: [] };
      expect((await provider.execute({ kind: 'calendar_today' }, actor)).status).toBe(
        'module_disabled',
      );

      flags.isEnabled.mockResolvedValue(true);
      const res = await provider.execute({ kind: 'calendar_today' }, actor);
      expect(res.status).toBe('ok');
      expect(res.data).toMatchObject({
        kind: 'calendar_today',
        pendingInvitesCount: 1,
        activeResourceBookingsCount: 0,
      });
      if (res.data?.kind === 'calendar_today') {
        expect(res.data.items).toHaveLength(1);
        expect(res.data.items[0]!.title).toBe('Принятая встреча');
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
