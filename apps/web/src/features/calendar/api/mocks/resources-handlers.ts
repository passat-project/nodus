import { http, HttpResponse } from 'msw';
import {
  Permission,
  archiveResourceBodySchema,
  cancelResourceBookingBodySchema,
  createResourceBodySchema,
  createResourceBookingBodySchema,
  createResourceTypeBodySchema,
  decideResourceBookingBodySchema,
  resourceAvailabilityBodySchema,
  updateResourceBodySchema,
  updateResourceBookingBodySchema,
  updateResourceTypeBodySchema,
} from '@nodus/contracts';

import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { mockResourceApprovalRequests } from './calendar-counters-mock.js';
import { MockResourceError, resourcesMockStore, type MockActor } from './resources-mock-store.js';

export function currentActor(): MockActor {
  const user = getMockActor();
  return {
    id: user.id,
    displayName: user.displayName,
    canManageAll: user.permissions.includes(Permission.CALENDAR_MANAGE_ALL),
    canManageWorkflow: user.permissions.includes(Permission.WORKFLOW_MANAGE),
    canPublish: user.permissions.includes(Permission.CALENDAR_COMPANY_EVENTS),
    canReadDirectory: user.permissions.includes(Permission.DIRECTORY_READ),
  };
}

/** Превращает `MockResourceError` в единый JSON-формат ошибки API (I7). */
export function handleMock(fn: () => unknown, status = 200) {
  try {
    return HttpResponse.json(fn() as never, { status });
  } catch (err) {
    if (err instanceof MockResourceError) {
      return HttpResponse.json(
        { code: err.code, message: err.message, details: err.details, traceId: 'msw-calendar' },
        { status: err.status },
      );
    }
    throw err;
  }
}

/**
 * MSW-хендлеры модуля «Календарь → Ресурсы» (#470):
 * буквальные пути (`/types`, `/bookings`, `/availability`) стоят строго перед `:id` (gotcha msw-query).
 */
export const resourcesHandlers = [
  http.get('/api/v1/resources/types', ({ request }) => {
    const url = new URL(request.url);
    const includeArchived = url.searchParams.get('includeArchived') === 'true';
    return handleMock(() => ({
      items: resourcesMockStore.listTypes(currentActor(), includeArchived),
    }));
  }),

  http.post('/api/v1/resources/types', async ({ request }) => {
    const body = createResourceTypeBodySchema.parse(await request.json());
    return handleMock(() => resourcesMockStore.createType(currentActor(), body), 201);
  }),

  http.patch('/api/v1/resources/types/:id', async ({ params, request }) => {
    const body = updateResourceTypeBodySchema.parse(await request.json());
    return handleMock(() => resourcesMockStore.updateType(currentActor(), String(params.id), body));
  }),

  http.post('/api/v1/resources/types/:id/archive', ({ params }) =>
    handleMock(() => resourcesMockStore.archiveType(currentActor(), String(params.id))),
  ),

  http.post('/api/v1/resources/types/:id/restore', ({ params }) =>
    handleMock(() => resourcesMockStore.restoreType(currentActor(), String(params.id))),
  ),

  http.get('/api/v1/resources/approval-requests', () =>
    handleMock(() => mockResourceApprovalRequests(resourcesMockStore, currentActor())),
  ),

  http.post('/api/v1/resources/availability', async ({ request }) => {
    const body = resourceAvailabilityBodySchema.parse(await request.json());
    return handleMock(() => resourcesMockStore.checkAvailability(currentActor(), body));
  }),

  http.get('/api/v1/resources/bookings', ({ request }) => {
    const url = new URL(request.url);
    const from = url.searchParams.get('from') ?? new Date(Date.now() - 86_400_000).toISOString();
    const to = url.searchParams.get('to') ?? new Date(Date.now() + 86_400_000 * 30).toISOString();
    const includeCancelled = url.searchParams.get('includeCancelled') === 'true';
    const typeId = url.searchParams.get('typeId') ?? undefined;
    const resourceId = url.searchParams.get('resourceId') ?? undefined;
    const holderUserId = url.searchParams.get('holderUserId') ?? undefined;
    const ownerUserId = url.searchParams.get('ownerUserId') ?? undefined;
    return handleMock(() => ({
      items: resourcesMockStore.listBookings(currentActor(), from, to, includeCancelled, {
        typeId,
        resourceId,
        holderUserId,
        ownerUserId,
      }),
    }));
  }),

  http.post('/api/v1/resources/bookings', async ({ request }) => {
    const body = createResourceBookingBodySchema.parse(await request.json());
    return handleMock(() => resourcesMockStore.createBooking(currentActor(), body), 201);
  }),

  http.get('/api/v1/resources/bookings/:id', ({ params }) =>
    handleMock(() => resourcesMockStore.getBooking(currentActor(), String(params.id))),
  ),

  http.patch('/api/v1/resources/bookings/:id', async ({ params, request }) => {
    const body = updateResourceBookingBodySchema.parse(await request.json());
    return handleMock(() =>
      resourcesMockStore.updateBooking(currentActor(), String(params.id), body),
    );
  }),

  http.post('/api/v1/resources/bookings/:id/decide', async ({ params, request }) => {
    const body = decideResourceBookingBodySchema.parse(await request.json());
    return handleMock(() =>
      resourcesMockStore.decideBooking(
        currentActor(),
        String(params.id),
        body.decision,
        body.reason,
      ),
    );
  }),

  http.post('/api/v1/resources/bookings/:id/return', ({ params }) =>
    handleMock(() => resourcesMockStore.returnBooking(currentActor(), String(params.id))),
  ),

  http.post('/api/v1/resources/bookings/:id/cancel', async ({ params, request }) => {
    const body = cancelResourceBookingBodySchema.parse(await request.json().catch(() => ({})));
    return handleMock(() =>
      resourcesMockStore.cancelBooking(currentActor(), String(params.id), body.scope),
    );
  }),

  http.get('/api/v1/resources', ({ request }) => {
    const url = new URL(request.url);
    const typeId = url.searchParams.get('typeId') ?? undefined;
    const includeArchived = url.searchParams.get('includeArchived') === 'true';
    return handleMock(() => ({
      items: resourcesMockStore.listResources(currentActor(), { typeId, includeArchived }),
    }));
  }),

  http.post('/api/v1/resources', async ({ request }) => {
    const body = createResourceBodySchema.parse(await request.json());
    return handleMock(() => resourcesMockStore.createResource(currentActor(), body), 201);
  }),

  http.patch('/api/v1/resources/:id', async ({ params, request }) => {
    const body = updateResourceBodySchema.parse(await request.json());
    return handleMock(() =>
      resourcesMockStore.updateResource(currentActor(), String(params.id), body),
    );
  }),

  http.post('/api/v1/resources/:id/archive', async ({ params, request }) => {
    const body = archiveResourceBodySchema.parse(await request.json().catch(() => ({})));
    return handleMock(() =>
      resourcesMockStore.archiveResource(
        currentActor(),
        String(params.id),
        body.cancelFutureBookings,
      ),
    );
  }),
];
