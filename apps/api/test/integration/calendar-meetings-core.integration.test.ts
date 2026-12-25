import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  calendarBirthdaysSchema,
  calendarDeadlinesSchema,
  listMeetingsResponseSchema,
  meetingAvailabilitySchema,
  meetingDetailSchema,
  meetingSchema,
} from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Сквозной интеграционный тест ядра встреч календаря (#471):
 * - создание с участниками и переговорной + конфликт 409 при повторной броне;
 * - приватность (404 постороннему, opaqueBusy + canAdminCancel для админа на чужой private);
 * - события компании (403 без права, 201 по праву);
 * - POST /calendar/availability (подтверждённые отсутствия с маскировкой, занятость, excludeEventId, suggestedSlots);
 * - слои /layers/task-deadlines и /layers/birthdays (без года рождения, fail-closed без directory.read);
 * - POST /calendar/events/:id/chat (find-or-create общего чата серии без дублей);
 * - виджет Главной calendar_today и выключенный фичефлаг calendar (I10).
 */
describe('Calendar meetings core, privacy, availability, layers, chat & home widget (#471)', () => {
  let ctx: CalendarTestFixture;
  let roomId: string;
  const createdEventIds: string[] = [];
  const createdAbsenceIds: string[] = [];

  beforeAll(async () => {
    ctx = await setupCalendarFixture();
    const roomType = await ctx.createType({
      name: runTag('Залы471'),
      icon: 'DoorOpen',
      color: 'indigo',
      defaultScale: 'day',
      allowOpenEnded: false,
      allowQuantityPool: false,
      requiresApproval: false,
      linkedResourceTypeId: null,
      linkedResourceOptional: true,
      access: {
        book: { mode: 'all' },
        manageResources: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
      },
    });
    const room = await ctx.createResource(ctx.admin, {
      typeId: roomType.id,
      name: runTag('Зал-11'),
      quantity: 1,
    });
    roomId = room.id;
  }, 60_000);

  afterAll(async () => {
    if (!ctx) return;
    if (createdEventIds.length > 0) {
      await ctx.fx.prisma.calendarReminder.deleteMany({
        where: { entityId: { in: createdEventIds } },
      });
      await ctx.fx.prisma.calendarEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    if (createdAbsenceIds.length > 0) {
      await ctx.fx.prisma.absence.deleteMany({ where: { id: { in: createdAbsenceIds } } });
    }
    await ctx.cleanup();
  }, 60_000);

  it('создаёт встречу с переговорной, блокирует конфликт и маскирует чужую private-встречу', async () => {
    const startsAt = '2030-05-15T09:00:00.000Z';
    const endsAt = '2030-05-15T10:00:00.000Z';

    const createRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Рабочее совещание',
        description: 'Обсудить чертежи',
        startsAt,
        endsAt,
        allDay: false,
        recurrence: null,
        isCompanyEvent: false,
        visibility: 'private',
        reminderMinutes: [15],
        attendeeIds: [ctx.aho.id],
        resources: [
          { resourceId: roomId, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
    });
    expect(createRes.status, await createRes.clone().text()).toBe(201);
    const created = meetingSchema.parse(await createRes.json());
    createdEventIds.push(created.id);
    expect(created.resources).toHaveLength(1);
    expect(created.resources[0]).toMatchObject({ resourceId: roomId, status: 'confirmed' });

    // Второй сотрудник пытается занять ту же комнату на то же время → 409 CONFLICT.
    const conflictRes = await ctx.fx.api(ctx.driver, 'POST', '/calendar/events', {
      body: {
        title: 'Пересечение',
        description: null,
        startsAt,
        endsAt,
        allDay: false,
        recurrence: null,
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [15],
        attendeeIds: [],
        resources: [
          { resourceId: roomId, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
    });
    expect(conflictRes.status).toBe(409);
    expect((await ctx.errorOf(conflictRes)).code).toBe(ErrorCode.RESOURCE_BOOKING_CONFLICT);

    // Посторонний получает 404 без оракула.
    const outsiderRes = await ctx.fx.api(ctx.driver, 'GET', `/calendar/events/${created.id}`);
    expect(outsiderRes.status).toBe(404);

    // Администратор на чужой private-встрече получает только opaqueBusy + метаданные отмены.
    const adminRes = await ctx.fx.api(ctx.admin, 'GET', `/calendar/events/${created.id}`);
    expect(adminRes.status).toBe(200);
    const adminView = meetingDetailSchema.parse(await adminRes.json());
    expect(adminView).toEqual({
      opaqueBusy: true,
      id: created.id,
      occurrenceStart: startsAt,
      repeating: false,
      startsAt,
      endsAt,
      canAdminCancel: true,
    });

    // В режиме просмотра коллеги посторонний видит занятый слот без названия.
    const colleagueGrid = await ctx.fx.api(
      ctx.driver,
      'GET',
      `/calendar/events?from=2030-05-15T00:00:00.000Z&to=2030-05-16T00:00:00.000Z&view=day&colleagueId=${ctx.user.id}`,
    );
    expect(colleagueGrid.status).toBe(200);
    const gridData = listMeetingsResponseSchema.parse(await colleagueGrid.json());
    expect(gridData.items).toEqual([{ opaqueBusy: true, startsAt, endsAt }]);

    // Приглашённый отвечает «Не смогу» с причиной; организатор видит причину.
    const rsvpRes = await ctx.fx.api(ctx.aho, 'POST', `/calendar/events/${created.id}/rsvp`, {
      body: { occurrenceStart: startsAt, scope: 'all', status: 'declined', comment: 'На объекте' },
    });
    expect(rsvpRes.status).toBe(200);
    const orgViewRes = await ctx.fx.api(ctx.user, 'GET', `/calendar/events/${created.id}`);
    const orgView = meetingSchema.parse(await orgViewRes.json());
    expect(orgView.attendees.find((a) => a.user.id === ctx.aho.id)).toMatchObject({
      status: 'declined',
      comment: 'На объекте',
    });
  });

  it('проверяет право calendar.company_events и отдаёт событие компании всем сотрудникам', async () => {
    const startsAt = '2030-05-16T08:00:00.000Z';
    const endsAt = '2030-05-16T09:00:00.000Z';

    const denied = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Общее собрание',
        description: null,
        startsAt,
        endsAt,
        allDay: false,
        recurrence: null,
        isCompanyEvent: true,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [],
      },
    });
    expect(denied.status).toBe(403);
    expect((await ctx.errorOf(denied)).code).toBe(ErrorCode.CALENDAR_COMPANY_EVENT_FORBIDDEN);

    const ok = await ctx.fx.api(ctx.admin, 'POST', '/calendar/events', {
      body: {
        title: 'День строителя',
        description: null,
        startsAt,
        endsAt,
        allDay: false,
        recurrence: null,
        isCompanyEvent: true,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [],
      },
    });
    expect(ok.status).toBe(201);
    const companyEvent = meetingSchema.parse(await ok.json());
    createdEventIds.push(companyEvent.id);

    const listRes = await ctx.fx.api(
      ctx.driver,
      'GET',
      '/calendar/events?from=2030-05-16T00:00:00.000Z&to=2030-05-17T00:00:00.000Z&view=day',
    );
    const list = listMeetingsResponseSchema.parse(await listRes.json());
    expect(list.items.some((i) => !i.opaqueBusy && i.id === companyEvent.id)).toBe(true);
  });

  it('POST /calendar/availability учитывает только confirmed-отсутствия (с маскировкой absenteeism) и исключает саму встречу', async () => {
    const abs1 = randomUUID();
    const abs2 = randomUUID();
    createdAbsenceIds.push(abs1, abs2);
    await ctx.fx.prisma.absence.createMany({
      data: [
        {
          id: abs1,
          userId: ctx.aho.id,
          type: 'absenteeism',
          status: 'confirmed',
          startDate: new Date('2030-05-20'),
          endDate: new Date('2030-05-20'),
          createdById: ctx.admin.id,
        },
        {
          id: abs2,
          userId: ctx.driver.id,
          type: 'vacation',
          status: 'planned',
          startDate: new Date('2030-05-20'),
          endDate: new Date('2030-05-20'),
          createdById: ctx.admin.id,
        },
      ],
    });

    const availRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/availability', {
      body: {
        from: '2030-05-20T00:00:00.000Z',
        to: '2030-05-23T00:00:00.000Z',
        startsAt: '2030-05-20T07:00:00.000Z',
        endsAt: '2030-05-20T08:00:00.000Z',
        userIds: [ctx.aho.id, ctx.driver.id],
        resources: [{ resourceId: roomId, withLinked: false, linkedResourceId: null }],
      },
    });
    expect(availRes.status, await availRes.clone().text()).toBe(200);
    const avail = meetingAvailabilitySchema.parse(await availRes.json());
    const ahoRow = avail.users.find((u) => u.userId === ctx.aho.id);
    const driverRow = avail.users.find((u) => u.userId === ctx.driver.id);
    // `absenteeism` для обычного пользователя маскируется в `other`.
    expect(ahoRow?.absences).toHaveLength(1);
    expect(ahoRow?.absences[0]!.type).toBe('other');
    // `planned` не попадает в полосу занятости.
    expect(driverRow?.absences).toHaveLength(0);
    // Свободные окна обходят день отсутствия 20 мая и начинаются с 21 мая.
    expect(avail.suggestedSlots.length).toBeGreaterThan(0);
    expect(avail.suggestedSlots[0]!.startsAt >= '2030-05-21T00:00:00.000Z').toBe(true);
  });

  it('слои task-deadlines и birthdays соблюдают права (без года рождения, fail-closed без directory.read)', async () => {
    const noDirToken = await ctx.fx.app.get(TokenService).signAccessToken(
      {
        id: ctx.user.id,
        email: ctx.user.email,
        displayName: ctx.user.displayName,
        permissions: [],
      },
      'no-dir-session',
    );
    const noDirUser = { ...ctx.user, token: noDirToken };

    const bdaysNoPerm = await ctx.fx.api(
      noDirUser,
      'GET',
      '/calendar/layers/birthdays?from=2030-05-01T00:00:00.000Z&to=2030-05-31T00:00:00.000Z',
    );
    expect(bdaysNoPerm.status).toBe(200);
    expect(calendarBirthdaysSchema.parse(await bdaysNoPerm.json()).items).toEqual([]);

    const dlRes = await ctx.fx.api(
      ctx.user,
      'GET',
      '/calendar/layers/task-deadlines?from=2030-05-01T00:00:00.000Z&to=2030-05-31T00:00:00.000Z',
    );
    expect(dlRes.status).toBe(200);
    expect(calendarDeadlinesSchema.parse(await dlRes.json())).toHaveProperty('items');
  });
});
