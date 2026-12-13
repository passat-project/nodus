import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  conversationListItemSchema,
  meetingSchema,
  widgetQueryResultSchema,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { setupCalendarFixture, type CalendarTestFixture } from './calendar-resources.fixtures.js';

/**
 * Интеграционный тест общего чата серии (`POST /calendar/events/:id/chat`)
 * и виджета Главной `calendar_today` (включая выключение флага `calendar`, #471).
 */
describe('Calendar meetings chat & home widget (#471)', () => {
  let ctx: CalendarTestFixture;
  const createdEventIds: string[] = [];
  const createdConversationIds: string[] = [];

  beforeAll(async () => {
    ctx = await setupCalendarFixture();
  });

  afterAll(async () => {
    if (createdEventIds.length > 0) {
      await ctx.fx.prisma.calendarReminder.deleteMany({
        where: { entityId: { in: createdEventIds } },
      });
      await ctx.fx.prisma.calendarEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    if (createdConversationIds.length > 0) {
      await ctx.fx.prisma.conversation.deleteMany({
        where: { id: { in: createdConversationIds } },
      });
    }
    await ctx.cleanup();
  });

  it('POST /calendar/events/:id/chat создаёт один общий чат серии и не плодит дублей', async () => {
    const startsAt = '2030-05-25T09:00:00.000Z';
    const endsAt = '2030-05-25T10:00:00.000Z';
    const createRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'С'.repeat(160),
        description: null,
        startsAt,
        endsAt,
        allDay: false,
        recurrence: null,
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [ctx.aho.id, ctx.driver.id],
        resources: [],
      },
    });
    const ev = meetingSchema.parse(await createRes.json());
    createdEventIds.push(ev.id);

    // Посторонний админ (не участник) получает 404.
    const forbiddenChat = await ctx.fx.api(ctx.admin, 'POST', `/calendar/events/${ev.id}/chat`, {
      body: { occurrenceStart: startsAt },
    });
    expect(forbiddenChat.status).toBe(404);

    const chat1Res = await ctx.fx.api(ctx.user, 'POST', `/calendar/events/${ev.id}/chat`, {
      body: { occurrenceStart: startsAt },
    });
    expect(chat1Res.status, await chat1Res.clone().text()).toBe(200);
    const chat1 = conversationListItemSchema.parse(await chat1Res.json());
    createdConversationIds.push(chat1.id);
    expect(chat1.type).toBe('group');
    expect(chat1.title).toBe('С'.repeat(128));

    // Повторный вызов другим участником возвращает ту же беседу.
    const chat2Res = await ctx.fx.api(ctx.aho, 'POST', `/calendar/events/${ev.id}/chat`, {
      body: { occurrenceStart: startsAt },
    });
    expect(chat2Res.status).toBe(200);
    const chat2 = conversationListItemSchema.parse(await chat2Res.json());
    expect(chat2.id).toBe(chat1.id);
  });

  it('виджет Главной calendar_today работает и скрывается при выключении флага calendar', async () => {
    const now = new Date();
    const startsAt = new Date(now.getTime() + 10 * 60_000).toISOString();
    const endsAt = new Date(now.getTime() + 70 * 60_000).toISOString();
    const createRes = await ctx.fx.api(ctx.admin, 'POST', '/calendar/events', {
      body: {
        title: 'Сегодняшняя летучка',
        description: null,
        startsAt,
        endsAt,
        allDay: false,
        recurrence: null,
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [ctx.user.id],
        resources: [],
      },
    });
    const ev = meetingSchema.parse(await createRes.json());
    createdEventIds.push(ev.id);

    const widgetRes = await ctx.fx.api(ctx.user, 'POST', '/home/widgets/query', {
      body: { kind: 'calendar_today', showResourceBookings: true },
    });
    expect(widgetRes.status, await widgetRes.clone().text()).toBe(200);
    const widget = widgetQueryResultSchema.parse(await widgetRes.json());
    expect(widget.status).toBe('ok');
    expect(widget.data?.kind).toBe('calendar_today');
    if (widget.data?.kind === 'calendar_today') {
      expect(widget.data.pendingInvitesCount).toBeGreaterThanOrEqual(1);
      expect(widget.data.items.some((i) => i.id === ev.id)).toBe(true);
    }

    // Выключаем флаг calendar → виджет отдаёт module_disabled, маршрут /calendar/events → 404.
    await ctx.fx.app.get(FeatureFlagService).setEnabled('calendar', false);
    try {
      const disabledEv = await ctx.fx.api(
        ctx.user,
        'GET',
        '/calendar/events?from=2030-05-01T00:00:00.000Z&to=2030-05-02T00:00:00.000Z&view=day',
      );
      expect(disabledEv.status).toBe(404);
      const disabledWidget = await ctx.fx.api(ctx.user, 'POST', '/home/widgets/query', {
        body: { kind: 'calendar_today' },
      });
      const dw = widgetQueryResultSchema.parse(await disabledWidget.json());
      expect(dw.status).toBe('module_disabled');
    } finally {
      await ctx.fx.app.get(FeatureFlagService).setEnabled('calendar', true);
    }
  });
});
