// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  RESOURCE_EVENTS,
  type Resource,
  type ResourceAvailabilityResponse,
  type ResourceBooking,
  type ResourceType,
} from '@nodus/contracts';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import { calendarKeys } from './calendar-keys.js';
import {
  useCheckResourceAvailability,
  useResourceBooking,
  useResourceBookings,
  useResources,
  useResourceTypes,
} from './calendar-queries.js';
import { pushResourceKeys } from '../socket/resources-invalidation.js';

/** Минимальная фикстура типа ресурса. */
function makeType(): ResourceType {
  const now = '2026-12-10T06:00:00.000Z';
  return {
    id: '47000000-0000-4000-8000-000000000001',
    code: 'meeting_rooms',
    customizedAt: null,
    catalogRevision: 1,
    name: 'Переговорные',
    icon: 'DoorOpen',
    color: 'emerald',
    defaultScale: 'day',
    allowOpenEnded: false,
    allowQuantityPool: false,
    bookableInMeeting: true,
    requiresApproval: false,
    linkedResourceTypeId: null,
    linkedResourceOptional: true,
    form: { fields: [] },
    access: DEFAULT_RESOURCE_TYPE_ACCESS,
    sortOrder: 1,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    resourcesCount: 1,
    viewer: { canBook: true, canManageResources: true },
  };
}

/** Минимальная фикстура ресурса. */
function makeResource(): Resource {
  const now = '2026-12-10T06:00:00.000Z';
  return {
    id: '47000000-0000-4000-8000-000000000101',
    typeId: '47000000-0000-4000-8000-000000000001',
    name: 'Конференц-зал №11',
    subtitle: '2 этаж',
    description: null,
    color: null,
    quantity: 1,
    ownerUserId: null,
    owner: null,
    status: 'available',
    statusReason: null,
    unavailableUntil: null,
    sortOrder: 1,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    activeBookingsCount: 0,
    availableNow: 1,
    canManage: true,
  };
}

/** Минимальная фикстура бронирования. */
function makeBooking(): ResourceBooking {
  const now = '2026-12-10T06:00:00.000Z';
  const uid = '11111111-1111-4111-8111-111111111111';
  return {
    id: '47000000-0000-4000-8000-000000000501',
    resourceId: '47000000-0000-4000-8000-000000000101',
    resourceName: 'Конференц-зал №11',
    resourceTypeId: '47000000-0000-4000-8000-000000000001',
    resourceColor: 'emerald',
    slotIndex: 0,
    seriesId: null,
    eventId: null,
    linkedParentBookingId: null,
    linkedChildBooking: null,
    linkedParentBooking: null,
    holderUserId: uid,
    holder: { id: uid, displayName: 'Админ', avatarUrl: null },
    createdById: uid,
    title: 'Совещание',
    comment: null,
    startsAt: '2026-12-15T06:00:00.000Z',
    endsAt: '2026-12-15T07:00:00.000Z',
    status: 'confirmed',
    hideDetails: false,
    detailsHidden: false,
    customFields: {},
    customFieldRefs: [],
    decidedById: null,
    decidedAt: null,
    decisionReason: null,
    returnedAt: null,
    returnedById: null,
    recurrence: null,
    permissions: { canEdit: true, canCancel: true, canDecide: false, canReturn: true },
    createdAt: now,
    updatedAt: now,
  };
}

/** Обёртка QueryClientProvider для renderHook. */
function makeWrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('calendar-queries и calendarKeys', () => {
  let qc: QueryClient;

  beforeEach(() => {
    apiMock.mockReset();
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  it('calendarKeys формирует стабильные ключи кэша, а pushResourceKeys покрывает ветки WS', () => {
    expect(calendarKeys.all).toEqual(['calendar']);
    expect(calendarKeys.typesRoot()).toEqual(['calendar', 'types']);
    expect(calendarKeys.types()).toEqual(['calendar', 'types', { includeArchived: false }]);
    expect(calendarKeys.types(true)).toEqual(['calendar', 'types', { includeArchived: true }]);
    expect(calendarKeys.resourcesRoot()).toEqual(['calendar', 'resources']);
    expect(calendarKeys.resources()).toEqual(['calendar', 'resources', {}]);
    expect(calendarKeys.bookingsRoot()).toEqual(['calendar', 'bookings']);
    expect(calendarKeys.bookingDetailRoot()).toEqual(['calendar', 'booking']);

    const push = vi.fn();
    expect(pushResourceKeys({ push } as never, RESOURCE_EVENTS.CHANGED, {})).toBe(true);
    expect(push).toHaveBeenCalledWith(calendarKeys.resourcesRoot(), 'list');
    expect(push).toHaveBeenCalledWith(calendarKeys.typesRoot(), 'list');

    push.mockClear();
    expect(pushResourceKeys({ push } as never, RESOURCE_EVENTS.BOOKING_CANCELLED, {})).toBe(true);
    expect(push).toHaveBeenCalledWith(calendarKeys.bookingDetailRoot(), 'feed');
  });

  it('useResourceTypes работает изолированно без провайдера и с QueryClientProvider', async () => {
    expect(renderHook(() => useResourceTypes()).result.current.fetchStatus).toBe('idle');
    const item = makeType();
    apiMock.mockResolvedValueOnce({ items: [item] });
    const { result } = renderHook(() => useResourceTypes({ includeArchived: true }), {
      wrapper: makeWrapper(qc),
    });
    await waitFor(() => expect(result.current.data).toEqual([item]));
    expect(apiMock).toHaveBeenCalledWith('/resources/types?includeArchived=true');
  });

  it('useResources, useResourceBookings, useResourceBooking и useCheckResourceAvailability вызывают API', async () => {
    const res = makeResource();
    const booking = makeBooking();
    const avail: ResourceAvailabilityResponse = {
      available: true,
      selectedResourceId: res.id,
      selectedLinkedResourceId: null,
      conflicts: [],
      suggestedSlots: [],
    };
    apiMock
      .mockResolvedValueOnce({ items: [res] })
      .mockResolvedValueOnce({ items: [booking] })
      .mockResolvedValueOnce(booking)
      .mockResolvedValueOnce(avail);

    const wrapper = makeWrapper(qc);
    const rHook = renderHook(
      () => useResources({ typeId: res.typeId, status: 'available', includeArchived: true }),
      { wrapper },
    );
    await waitFor(() => expect(rHook.result.current.data).toEqual([res]));
    expect(apiMock).toHaveBeenNthCalledWith(
      1,
      `/resources?typeId=${res.typeId}&status=available&includeArchived=true`,
    );

    const bHook = renderHook(
      () => useResourceBookings({ from: '2026-12-14', to: '2026-12-20', includeCancelled: true }),
      { wrapper },
    );
    await waitFor(() => expect(bHook.result.current.data).toEqual([booking]));
    expect(apiMock).toHaveBeenNthCalledWith(
      2,
      '/resources/bookings?from=2026-12-14&to=2026-12-20&includeCancelled=true',
    );

    const oneHook = renderHook(() => useResourceBooking(booking.id), { wrapper });
    await waitFor(() => expect(oneHook.result.current.data).toEqual(booking));
    expect(apiMock).toHaveBeenNthCalledWith(3, `/resources/bookings/${booking.id}`);

    const checkHook = renderHook(() => useCheckResourceAvailability(), { wrapper });
    const body = {
      selection: { mode: 'resource' as const, resourceId: res.id },
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
    };
    await act(async () => {
      const out = await checkHook.result.current.mutateAsync(body);
      expect(out.available).toBe(true);
    });
    expect(apiMock).toHaveBeenNthCalledWith(4, '/resources/availability', { method: 'POST', body });
  });
});
