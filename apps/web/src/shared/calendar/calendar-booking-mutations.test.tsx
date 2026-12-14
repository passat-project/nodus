// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ResourceBooking } from '@nodus/contracts';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import {
  useCancelResourceBooking,
  useDecideResourceBooking,
  useReturnResourceBooking,
  useUpdateResourceBooking,
} from './calendar-booking-mutations.js';
import { calendarKeys } from './calendar-keys.js';

/** Создаёт deferred promise для детерминированной проверки оптимистичной мутации и отката (I4). */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Базовая фикстура бронирования для тестов кэша. */
function makeBooking(overrides: Partial<ResourceBooking> = {}): ResourceBooking {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    resourceId: '00000000-0000-4000-8000-000000000201',
    resourceName: 'Конференц-зал №11',
    resourceTypeId: '00000000-0000-4000-8000-000000000301',
    resourceColor: 'blue',
    slotIndex: 0,
    seriesId: null,
    eventId: null,
    linkedParentBookingId: null,
    linkedChildBooking: null,
    linkedParentBooking: null,
    holderUserId: '00000000-0000-4000-8000-000000000001',
    holder: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Админ', avatarUrl: null },
    createdById: '00000000-0000-4000-8000-000000000001',
    title: 'Планёрка',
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
    createdAt: '2026-12-10T06:00:00.000Z',
    updatedAt: '2026-12-10T06:00:00.000Z',
    ...overrides,
  };
}

/** Обёртка QueryClientProvider для renderHook. */
function makeWrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('calendar-booking-mutations (I4: оптимистичный UI и откат)', () => {
  let qc: QueryClient;
  const listKey = calendarKeys.bookings({ from: '2026-12-14', to: '2026-12-20' });

  beforeEach(() => {
    apiMock.mockReset();
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  it('useUpdateResourceBooking применяет оптимистичный перенос и откатывает при ошибке', async () => {
    const original = makeBooking();
    qc.setQueryData(listKey, [original]);
    qc.setQueryData(calendarKeys.booking(original.id), original);

    const pending = deferred<ResourceBooking>();
    apiMock.mockReturnValueOnce(pending.promise);

    const { result } = renderHook(() => useUpdateResourceBooking(), { wrapper: makeWrapper(qc) });

    act(() => {
      result.current.mutate({
        id: original.id,
        patch: { startsAt: '2026-12-15T08:00:00.000Z', endsAt: '2026-12-15T09:00:00.000Z' },
      });
    });

    await waitFor(() => {
      expect(qc.getQueryData<ResourceBooking[]>(listKey)?.[0]?.startsAt).toBe(
        '2026-12-15T08:00:00.000Z',
      );
    });
    expect(qc.getQueryData<ResourceBooking>(calendarKeys.booking(original.id))?.startsAt).toBe(
      '2026-12-15T08:00:00.000Z',
    );

    await act(async () => {
      pending.reject(new Error('409 conflict'));
      await pending.promise.catch(() => undefined);
    });

    await waitFor(() => {
      expect(qc.getQueryData<ResourceBooking[]>(listKey)?.[0]?.startsAt).toBe(original.startsAt);
    });
    expect(qc.getQueryData<ResourceBooking>(calendarKeys.booking(original.id))?.startsAt).toBe(
      original.startsAt,
    );
  });

  it('useDecideResourceBooking оптимистично меняет статус, убирает из очереди «Заявки» и откатывает при ошибке', async () => {
    const pendingBooking = makeBooking({ status: 'pending' });
    const otherBooking = makeBooking({ id: 'b-other', status: 'pending' });
    qc.setQueryData(listKey, [pendingBooking]);
    qc.setQueryData(calendarKeys.approvalRequestsRoot(), {
      canReview: true,
      items: [
        { booking: pendingBooking, urgent: true },
        { booking: otherBooking, urgent: false },
      ],
    });
    const req = deferred<ResourceBooking>();
    apiMock.mockReturnValueOnce(req.promise);

    const { result } = renderHook(() => useDecideResourceBooking(), { wrapper: makeWrapper(qc) });

    act(() => {
      result.current.mutate({ id: pendingBooking.id, body: { decision: 'approve' } });
    });

    await waitFor(() => {
      expect(qc.getQueryData<ResourceBooking[]>(listKey)?.[0]?.status).toBe('confirmed');
    });
    expect(
      qc
        .getQueryData<{ items: Array<{ booking: ResourceBooking }> }>(
          calendarKeys.approvalRequestsRoot(),
        )
        ?.items.map((row) => row.booking.id),
    ).toEqual([otherBooking.id]);

    await act(async () => {
      req.reject(new Error('forbidden'));
      await req.promise.catch(() => undefined);
    });

    await waitFor(() => {
      expect(qc.getQueryData<ResourceBooking[]>(listKey)?.[0]?.status).toBe('pending');
    });
    expect(
      qc
        .getQueryData<{ items: Array<{ booking: ResourceBooking }> }>(
          calendarKeys.approvalRequestsRoot(),
        )
        ?.items.map((row) => row.booking.id),
    ).toEqual([pendingBooking.id, otherBooking.id]);
  });

  it('useReturnResourceBooking и useCancelResourceBooking оптимистично обновляют статус', async () => {
    const b = makeBooking();
    qc.setQueryData(listKey, [b]);
    const reqReturn = deferred<ResourceBooking>();
    apiMock.mockReturnValueOnce(reqReturn.promise);

    const { result: ret } = renderHook(() => useReturnResourceBooking(), {
      wrapper: makeWrapper(qc),
    });
    act(() => ret.current.mutate(b.id));
    await waitFor(() => {
      expect(qc.getQueryData<ResourceBooking[]>(listKey)?.[0]?.status).toBe('returned');
    });
    await act(async () => {
      reqReturn.resolve({ ...b, status: 'returned' });
    });

    const reqCancel = deferred<ResourceBooking>();
    apiMock.mockReturnValueOnce(reqCancel.promise);
    qc.setQueryData(calendarKeys.approvalRequestsRoot(), {
      canReview: true,
      items: [{ booking: b, urgent: false }],
    });
    const { result: cancel } = renderHook(() => useCancelResourceBooking(), {
      wrapper: makeWrapper(qc),
    });
    act(() => cancel.current.mutate({ id: b.id, body: { scope: 'this' } }));
    await waitFor(() => {
      expect(qc.getQueryData<ResourceBooking[]>(listKey)?.[0]?.status).toBe('cancelled');
    });
    expect(
      qc.getQueryData<{ items: unknown[] }>(calendarKeys.approvalRequestsRoot())?.items,
    ).toEqual([]);
    await act(async () => {
      reqCancel.reject(new Error('network'));
      await reqCancel.promise.catch(() => undefined);
    });
    await waitFor(() => {
      expect(qc.getQueryData<ResourceBooking[]>(listKey)?.[0]?.status).toBe('returned');
    });
  });
});
