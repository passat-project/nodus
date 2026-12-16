import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, RESOURCE_EVENTS } from '@nodus/contracts';

import { CalendarNotificationsHandler } from './calendar-notifications.handler.js';
import { ResourceBookingNotificationsHandler } from './resource-booking-notifications.handler.js';
import { WebPushPrivacyService } from '../web-push-privacy.service.js';

/** Создаёт заглушки зависимостей для unit-тестов обработчиков уведомлений #471. */
function makeNotificationDeps(enabled = true) {
  const createdRows: unknown[] = [];
  const emitted: unknown[] = [];
  const repo = {
    createFromEvent: vi.fn(async (rows: unknown[]) => {
      createdRows.push(...rows);
      return rows.map((r, idx) => ({ ...(r as Record<string, unknown>), seq: BigInt(idx + 1) }));
    }),
    markDispatched: vi.fn(),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn(async (_tx, type, payload) => emitted.push({ type, payload })) };
  const featureFlags = { isEnabled: vi.fn(async () => enabled) };
  const notifications = {
    shouldDeliver: vi.fn(async () => true),
    actorRef: vi.fn(async (id: string) => ({
      id,
      displayName: 'Иван Петров',
      avatarUrl: 'https://cdn.local/avatar.png',
    })),
    buildSnapshot: vi.fn((row: Record<string, unknown>) => ({
      id: row.id,
      userId: row.user_id,
      kind: row.kind,
      preview: row.preview,
    })),
  };
  return { repo, txRunner, eventBus, featureFlags, notifications, createdRows, emitted };
}

describe('CalendarNotificationsHandler и WebPushPrivacyService (#471)', () => {
  it('пишет уведомления для всех 6 видов calendar.*, исключая актора (кроме reminder_triggered)', async () => {
    const deps = makeNotificationDeps(true);
    const handler = new CalendarNotificationsHandler(
      deps.repo as never,
      deps.txRunner as never,
      deps.eventBus as never,
      deps.featureFlags as never,
      deps.notifications as never,
    );

    const eventId = randomUUID();
    const actorId = randomUUID();
    const guestId = randomUUID();
    const startsAt = '2026-12-20T09:00:00.000Z';

    await handler.handle({
      id: randomUUID(),
      type: CALENDAR_EVENTS.INVITED,
      aggregateType: 'calendar_event',
      aggregateId: eventId,
      actorId,
      payload: {
        eventId,
        title: 'Планёрка',
        visibility: 'default',
        startsAt,
        recipientIds: [actorId, guestId],
        actorId,
      },
      createdAt: startsAt,
    });
    expect(deps.createdRows).toHaveLength(1);
    expect(deps.createdRows[0]).toMatchObject({
      user_id: guestId,
      kind: 'calendar.invited',
      source_type: 'calendar_event',
      source_id: eventId,
    });

    // Напоминание доставляется самому организатору (actorId отсутствует).
    await handler.handle({
      id: randomUUID(),
      type: CALENDAR_EVENTS.REMINDER_TRIGGERED,
      aggregateType: 'calendar_event',
      aggregateId: eventId,
      actorId: null,
      payload: {
        eventId,
        title: 'Личная встреча',
        visibility: 'private',
        startsAt,
        recipientIds: [actorId],
      },
      createdAt: startsAt,
    });
    expect(deps.createdRows).toHaveLength(2);
    expect(deps.createdRows[1]).toMatchObject({
      user_id: actorId,
      kind: 'calendar.reminder',
      priority: 'high',
    });

    // Отцепление ресурса и RSVP.
    await handler.handle({
      id: randomUUID(),
      type: CALENDAR_EVENTS.RESOURCE_DETACHED,
      aggregateType: 'calendar_event',
      aggregateId: eventId,
      actorId: guestId,
      payload: {
        eventId,
        title: 'Планёрка',
        visibility: 'default',
        startsAt,
        recipientIds: [actorId],
        actorId: guestId,
        resourceName: 'Конференц-зал №11',
      },
      createdAt: startsAt,
    });
    expect(deps.createdRows[2]).toMatchObject({
      kind: 'calendar.resource_detached',
      preview: expect.stringContaining('Конференц-зал №11'),
    });

    // Обновление, отмена и RSVP с actorRef для проброса subjectTitle и аватара (#1626).
    for (const [evType, extra] of [
      [CALENDAR_EVENTS.EVENT_UPDATED, {}],
      [CALENDAR_EVENTS.EVENT_CANCELLED, { reason: 'перенос' }],
      [CALENDAR_EVENTS.RSVP_CHANGED, { rsvpStatus: 'tentative', reason: 'уточню' }],
    ] as const) {
      await handler.handle({
        id: randomUUID(),
        type: evType,
        aggregateType: 'calendar_event',
        aggregateId: eventId,
        actorId: guestId,
        payload: {
          eventId,
          title: 'Планёрка',
          visibility: 'default',
          startsAt,
          recipientIds: [actorId],
          actorId: guestId,
          ...extra,
        },
        createdAt: startsAt,
      });
    }
    expect(deps.createdRows).toHaveLength(6);
    expect(deps.createdRows[3]).toMatchObject({ subject_title: 'Планёрка' });
    expect(deps.createdRows[4]).toMatchObject({ preview: expect.stringContaining('перенос') });
    expect(deps.createdRows[5]).toMatchObject({ preview: expect.stringContaining('возможно') });
    expect(deps.notifications.actorRef).toHaveBeenCalledWith(guestId, expect.anything());
  });

  it('ResourceBookingNotificationsHandler обрабатывает resource.booking_return_due', async () => {
    const deps = makeNotificationDeps(true);
    const handler = new ResourceBookingNotificationsHandler(
      deps.repo as never,
      deps.txRunner as never,
      deps.eventBus as never,
      deps.featureFlags as never,
      deps.notifications as never,
    );
    const bookingId = randomUUID();
    const holderId = randomUUID();
    await handler.handle({
      id: randomUUID(),
      type: RESOURCE_EVENTS.BOOKING_RETURN_DUE,
      aggregateType: 'resource_booking',
      aggregateId: bookingId,
      actorId: null,
      payload: {
        bookingId,
        resourceId: randomUUID(),
        resourceName: 'Тепловизор Flir',
        holderUserId: holderId,
        endsAt: '2026-12-22T15:00:00.000Z',
      },
      createdAt: '2026-12-21T15:00:00.000Z',
    });
    expect(deps.createdRows).toHaveLength(1);
    expect(deps.createdRows[0]).toMatchObject({
      user_id: holderId,
      kind: 'resource.booking_return_due',
      source_type: 'resource_booking',
      source_id: bookingId,
    });
  });

  it('WebPushPrivacyService маскирует private-встречи и работает fail-closed без порта', async () => {
    const failClosed = new WebPushPrivacyService();
    expect(
      await failClosed.shouldMask({
        source_type: 'calendar_event',
        source_id: randomUUID(),
        conversation_id: null,
      }),
    ).toBe(true);

    const isPrivateEvent = vi.fn(async (id: string) => id === 'priv-id');
    const isPrivateConversation = vi.fn(async (id: string) => id === 'priv-conv');
    const service = new WebPushPrivacyService(
      {
        conversationRefs: vi.fn(async (ids: string[]) =>
          ids.map((id) => ({ id, type: 'group', letterId: null, taskId: null })),
        ),
      } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      { isPrivateEvent, isPrivateConversation },
    );
    expect(
      await service.shouldMask({
        source_type: 'message',
        source_id: 'msg-1',
        conversation_id: 'priv-conv',
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'calendar_event',
        source_id: 'priv-id',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'calendar_event',
        source_id: 'open-id',
        conversation_id: null,
      }),
    ).toBe(false);
  });
});
