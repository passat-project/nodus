import {
  shiftCalendarDate,
  type CreateMeetingBody,
  type MeetingSummary,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { demoInvitationId } from '../../../../shared/mocks/data/calendar.js';
import { userIds, userRef } from '../../../../shared/mocks/data/users.js';
import { isoToMinskParts, minskDateTimeToIso } from '../../lib/booking-timeline.js';
import { MeetingsMockStore } from './meetings-mock-store.js';
import { MOCK_RESOURCE_IDS, resourcesMockStore, type MockActor } from './resources-mock-store.js';

export const meetingsStore = new MeetingsMockStore(resourcesMockStore);
const today = () => isoToMinskParts(new Date().toISOString()).date;
let seeded = false;

/** Подвижные даты: даже в выходной в неделе есть пример приглашения и встреча на сегодня. */
export function seedMeetings() {
  if (seeded) return;
  seeded = true;
  const day = today();
  const monday = shiftCalendarDate(day, -((new Date(day).getUTCDay() + 6) % 7));
  const actor = (id: string): MockActor => ({
    ...userRef(id),
    canManageAll: true,
    canManageWorkflow: true,
    canReadDirectory: true,
  });
  const me = actor(userIds.klimovich);
  const lead = actor(userIds.polomar);
  const create = (
    owner: MockActor,
    date: string,
    start: string,
    end: string,
    title: string,
    extra: Partial<CreateMeetingBody> = {},
    id?: string,
  ) =>
    meetingsStore.create(
      owner,
      {
        title,
        startsAt: minskDateTimeToIso(date, start),
        endsAt: minskDateTimeToIso(date, end),
        description: null,
        attendeeIds: [],
        allDay: false,
        isCompanyEvent: false,
        visibility: 'default',
        resources: [],
        recurrence: null,
        projectId: null,
        taskId: null,
        reminderMinutes: [15],
        meetingUrl: null,
        ...extra,
      },
      id,
    );
  const room = (resourceId: string) => ({
    resourceId,
    withLinked: false,
    linkedResourceId: null,
    customFields: {},
  });
  create(me, monday, '09:00', '09:30', 'Планёрка отдела', {
    recurrence: { frequency: 'weekdays', interval: 1 },
    attendeeIds: [userIds.klevantovich, userIds.karpovich],
    resources: [room(MOCK_RESOURCE_IDS.smallRoom)],
  });
  create(me, monday, '11:00', '12:30', 'График выдачи документации', { attendeeIds: [lead.id] });
  create(lead, shiftCalendarDate(monday, 1), '13:00', '14:00', 'Совет главных инженеров', {
    isCompanyEvent: true,
  });
  create(me, shiftCalendarDate(monday, 2), '10:00', '11:30', 'Обход площадки', {
    attendeeIds: [userIds.shaiderova],
  });
  create(me, shiftCalendarDate(monday, 3), '14:00', '15:00', 'Собеседование', {
    visibility: 'private',
  });
  create(lead, shiftCalendarDate(monday, 4), '11:30', '12:30', 'Семинар по проектированию', {
    isCompanyEvent: true,
  });
  create(
    lead,
    day,
    '16:30',
    '17:30',
    'Согласование планировок',
    {
      attendeeIds: [me.id, userIds.klevantovich],
      description: 'Сверим замечания к планам этажей и согласуем состав следующей выдачи.',
      resources: [room(MOCK_RESOURCE_IDS.confHall11), room(MOCK_RESOURCE_IDS.laptopBim)],
    },
    demoInvitationId,
  );
  create(me, day, '12:00', '13:00', 'Рабочая встреча с заказчиком', {
    attendeeIds: [userIds.karpovich],
  });
  create(lead, day, '10:30', '11:30', 'Переговоры подрядчика', { visibility: 'private' });
  create(me, shiftCalendarDate(day, 1), '14:30', '15:30', 'Проверка сводной модели');
}

export function mockCalendarToday(actor: MockActor, showBookings = true): WidgetQueryResult {
  const from = minskDateTimeToIso(today(), '00:00');
  const to = minskDateTimeToIso(shiftCalendarDate(today(), 1), '00:00');
  const meetings = meetingsStore
    .list(actor, { view: 'day', from, to })
    .items.filter((m): m is MeetingSummary => !m.opaqueBusy && m.rsvpStatus !== 'declined');
  const bookings = resourcesMockStore
    .listBookings(actor, from, to, false, { holderUserId: actor.id })
    .filter((b) => b.endsAt && !b.eventId && !b.linkedParentBookingId && b.status !== 'returned');
  const items = [
    ...meetings.map(
      ({ id, title, startsAt, endsAt, allDay, occurrenceStart, locationLabel, rsvpStatus }) => ({
        id,
        title,
        startsAt,
        endsAt,
        allDay,
        occurrenceStart,
        locationLabel,
        rsvpStatus,
        kind: 'meeting' as const,
      }),
    ),
    ...(showBookings
      ? bookings.map((b) => ({
          id: b.id,
          title: b.title ?? b.resourceName,
          startsAt: b.startsAt,
          endsAt: b.endsAt!,
          allDay: false,
          locationLabel: b.resourceName,
          kind: 'booking' as const,
        }))
      : []),
  ].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const pending = meetingsStore
    .list(actor, {
      view: 'month',
      from,
      to: minskDateTimeToIso(shiftCalendarDate(today(), 93), '00:00'),
    })
    .items.filter(
      (m) => !m.opaqueBusy && m.rsvpStatus === 'pending' && Date.parse(m.endsAt) > Date.now(),
    );
  return {
    status: items.length ? 'ok' : 'empty',
    generatedAt: new Date().toISOString(),
    data: {
      kind: 'calendar_today',
      items: items.slice(0, 5),
      pendingInvitesCount: new Set(pending.map((m) => m.id)).size,
      activeResourceBookingsCount: bookings.length,
    },
  };
}
