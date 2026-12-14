import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  CancelResourceBookingBody,
  CreateResourceBookingBody,
  CreateResourceBookingResponse,
  DecideResourceBookingBody,
  ResourceApprovalRequestsResponse,
  ResourceBooking,
  UpdateResourceBookingBody,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { homeKeys } from '../api/home-keys.js';
import { invalidateNow } from '../api/task-invalidate.js';
import { calendarKeys } from './calendar-keys.js';

/** Снимает снапшот и применяет оптимистичный патч ко всем кэшам списков, заявок и детали брони (I4). */
async function patchBookingCache(
  qc: QueryClient,
  id: string,
  updater: (booking: ResourceBooking) => ResourceBooking,
  removeFromRequests = false,
) {
  await qc.cancelQueries({ queryKey: calendarKeys.bookingsRoot() });
  await qc.cancelQueries({ queryKey: calendarKeys.booking(id) });
  if (removeFromRequests) {
    await qc.cancelQueries({ queryKey: calendarKeys.approvalRequestsRoot() });
  }
  const prevLists = qc.getQueriesData<ResourceBooking[]>({
    queryKey: calendarKeys.bookingsRoot(),
  });
  const prevDetail = qc.getQueryData<ResourceBooking>(calendarKeys.booking(id));
  const prevRequests = removeFromRequests
    ? qc.getQueryData<ResourceApprovalRequestsResponse>(calendarKeys.approvalRequestsRoot())
    : undefined;
  qc.setQueriesData<ResourceBooking[]>({ queryKey: calendarKeys.bookingsRoot() }, (items) =>
    items?.map((item) => (item.id === id ? updater(item) : item)),
  );
  if (prevDetail) qc.setQueryData(calendarKeys.booking(id), updater(prevDetail));
  if (removeFromRequests && prevRequests) {
    qc.setQueryData<ResourceApprovalRequestsResponse>(calendarKeys.approvalRequestsRoot(), {
      ...prevRequests,
      items: prevRequests.items.filter((item) => item.booking.id !== id),
    });
  }
  return { prevLists, prevDetail, prevRequests, id };
}

/** Откатывает оптимистичный патч брони и очереди заявок при ошибке сервера. */
function rollbackBookingCache(
  qc: QueryClient,
  ctx?: {
    prevLists: [readonly unknown[], ResourceBooking[] | undefined][];
    prevDetail: ResourceBooking | undefined;
    prevRequests: ResourceApprovalRequestsResponse | undefined;
    id: string;
  },
) {
  if (!ctx) return;
  for (const [key, data] of ctx.prevLists) qc.setQueryData(key, data);
  if (ctx.prevDetail) qc.setQueryData(calendarKeys.booking(ctx.id), ctx.prevDetail);
  if (ctx.prevRequests) qc.setQueryData(calendarKeys.approvalRequestsRoot(), ctx.prevRequests);
}

/** Инвалидирует затронутые ключи через `invalidateNow`, гася повторное WS-эхо актора. */
function settleBookingCache(qc: QueryClient) {
  for (const key of [
    calendarKeys.counters(),
    calendarKeys.approvalRequestsRoot(),
    calendarKeys.availabilityRoot(),
    calendarKeys.eventsRoot(),
    homeKeys.widgetQueries(),
    calendarKeys.meetingsRoot(),
    calendarKeys.bookingsRoot(),
    calendarKeys.bookingDetailRoot(),
    calendarKeys.resourcesRoot(),
  ]) {
    void invalidateNow(qc, key);
  }
}

/** Создание бронирования или серии (`POST /resources/bookings`). */
export function useCreateResourceBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateResourceBookingBody) =>
      api<CreateResourceBookingResponse>('/resources/bookings', { method: 'POST', body }),
    onSettled: () => settleBookingCache(qc),
  });
}

/** Изменение бронирования (`PATCH /resources/bookings/:id`) с оптимистичным откатом (I4). */
export function useUpdateResourceBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateResourceBookingBody }) =>
      api<ResourceBooking>(`/resources/bookings/${id}`, { method: 'PATCH', body: patch }),
    onMutate: ({ id, patch }) =>
      patchBookingCache(qc, id, (b) => ({
        ...b,
        ...(patch.startsAt !== undefined ? { startsAt: patch.startsAt } : {}),
        ...(patch.endsAt !== undefined ? { endsAt: patch.endsAt } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.comment !== undefined ? { comment: patch.comment } : {}),
        ...(patch.hideDetails !== undefined ? { hideDetails: patch.hideDetails } : {}),
        ...(patch.resourceId !== undefined ? { resourceId: patch.resourceId } : {}),
      })),
    onError: (_err, _vars, ctx) => rollbackBookingCache(qc, ctx),
    onSettled: () => settleBookingCache(qc),
  });
}

/** Согласование или отклонение брони (`POST /resources/bookings/:id/decide`). */
export function useDecideResourceBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: DecideResourceBookingBody }) =>
      api<ResourceBooking>(`/resources/bookings/${id}/decide`, { method: 'POST', body }),
    onMutate: ({ id, body }) =>
      patchBookingCache(
        qc,
        id,
        (b) => ({
          ...b,
          status: body.decision === 'approve' ? 'confirmed' : 'rejected',
        }),
        true,
      ),
    onError: (_err, _vars, ctx) => rollbackBookingCache(qc, ctx),
    onSettled: () => settleBookingCache(qc),
  });
}

/** Досрочный возврат ресурса («Вернуть»; `POST /resources/bookings/:id/return`). */
export function useReturnResourceBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<ResourceBooking>(`/resources/bookings/${id}/return`, { method: 'POST', body: {} }),
    onMutate: (id) => {
      const nowIso = new Date().toISOString();
      return patchBookingCache(qc, id, (b) => ({ ...b, status: 'returned', returnedAt: nowIso }));
    },
    onError: (_err, _vars, ctx) => rollbackBookingCache(qc, ctx),
    onSettled: () => settleBookingCache(qc),
  });
}

/** Отмена бронирования или серии (`POST /resources/bookings/:id/cancel`). */
export function useCancelResourceBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body?: CancelResourceBookingBody }) =>
      api<ResourceBooking>(`/resources/bookings/${id}/cancel`, {
        method: 'POST',
        body: body ?? {},
      }),
    onMutate: ({ id }) => patchBookingCache(qc, id, (b) => ({ ...b, status: 'cancelled' }), true),
    onError: (_err, _vars, ctx) => rollbackBookingCache(qc, ctx),
    onSettled: () => settleBookingCache(qc),
  });
}
