import {
  ErrorCode,
  calendarWindowSchema,
  cancelMeetingBodySchema,
  createMeetingBodySchema,
  isOpenState,
  listMeetingsQuerySchema,
  meetingAvailabilityBodySchema,
  meetingChatBodySchema,
  meetingDetailQuerySchema,
  respondMeetingBodySchema,
  updateMeetingBodySchema,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';
import { ZodError } from 'zod';

import { demoBirthdays } from '../../../../shared/mocks/data/home.js';
import { demoTasks } from '../../../../shared/mocks/data/task-items.js';
import { minskDateTimeToIso } from '../../lib/booking-timeline.js';
import { mockCalendarCounters, mockCalendarInvitations } from './calendar-counters-mock.js';
import { mockAvailability } from './meetings-mock-availability.js';
import { meetingsStore as store } from './meetings-mock-data.js';
import { currentActor, handleMock } from './resources-handlers.js';
import { resourcesMockStore } from './resources-mock-store.js';

const path = '/api/v1/calendar';
const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);
function respond(read: () => unknown, status = 200) {
  try {
    return handleMock(read, status);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    return HttpResponse.json(
      {
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Проверьте поля встречи',
        traceId: 'msw-calendar',
        details: error.issues,
      },
      { status: 400 },
    );
  }
}

export const meetingHandlers = [
  http.get(`${path}/counters`, () =>
    respond(() => mockCalendarCounters(store, resourcesMockStore, currentActor())),
  ),
  http.get(`${path}/invitations`, () =>
    respond(() => mockCalendarInvitations(store, currentActor())),
  ),
  http.get(`${path}/events`, ({ request }) =>
    respond(() => store.list(currentActor(), listMeetingsQuerySchema.parse(query(request)))),
  ),
  http.get(`${path}/events/:id`, ({ request, params }) =>
    respond(() =>
      store.detail(
        currentActor(),
        String(params.id),
        meetingDetailQuerySchema.parse(query(request)).occurrenceStart,
      ),
    ),
  ),
  http.post(`${path}/events`, async ({ request }) => {
    const body = await request.json();
    return respond(() => store.create(currentActor(), createMeetingBodySchema.parse(body)), 201);
  }),
  http.patch(`${path}/events/:id`, async ({ request, params }) => {
    const body = await request.json();
    return respond(() =>
      store.update(currentActor(), String(params.id), updateMeetingBodySchema.parse(body)),
    );
  }),
  http.post(`${path}/events/:id/cancel`, async ({ request, params }) => {
    const body = await request.json();
    return respond(() => {
      store.cancel(currentActor(), String(params.id), cancelMeetingBodySchema.parse(body));
      return { ok: true };
    });
  }),
  http.post(`${path}/events/:id/rsvp`, async ({ request, params }) => {
    const body = await request.json();
    return respond(() =>
      store.respond(currentActor(), String(params.id), respondMeetingBodySchema.parse(body)),
    );
  }),
  http.post(`${path}/events/:id/chat`, async ({ request, params }) => {
    const body = await request.json();
    return respond(() =>
      store.chat(currentActor(), String(params.id), meetingChatBodySchema.parse(body)),
    );
  }),
  http.post(`${path}/availability`, async ({ request }) => {
    const body = await request.json();
    return respond(() =>
      mockAvailability(store, currentActor(), meetingAvailabilityBodySchema.parse(body)),
    );
  }),
  http.get(`${path}/layers/task-deadlines`, ({ request }) =>
    respond(() => {
      const { from, to } = calendarWindowSchema.parse(query(request));
      const { id } = currentActor();
      const items = demoTasks
        .flatMap((task) => {
          if (
            !task.deadline ||
            task.deadline < from ||
            task.deadline >= to ||
            !isOpenState(task.stage.systemState)
          )
            return [];
          if (![task.creator, task.assignee, ...task.participants].some((u) => u?.id === id))
            return [];
          return [{ id: task.id, number: task.number, title: task.title, deadline: task.deadline }];
        })
        .sort((a, b) => a.deadline.localeCompare(b.deadline) || a.id.localeCompare(b.id));
      return { items: items.slice(0, 200) };
    }),
  ),
  http.get(`${path}/layers/birthdays`, ({ request }) =>
    respond(() => {
      const { from, to } = calendarWindowSchema.parse(query(request));
      return {
        items: !currentActor().canReadDirectory
          ? []
          : demoBirthdays
              .filter((b) => {
                const at = minskDateTimeToIso(b.date, '00:00');
                return from <= at && at < to;
              })
              .map(({ user, date }) => ({ user, date })),
      };
    }),
  ),
];
