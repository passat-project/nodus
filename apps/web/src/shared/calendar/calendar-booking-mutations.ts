import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  CancelResourceBookingBody,
  CreateResourceBookingBody,
  CreateResourceBookingResponse,
  DecideResourceBookingBody,
  ResourceBooking,
  UpdateResourceBookingBody,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { homeKeys } from '../api/home-keys.js';
import { calendarKeys } from './calendar-keys.js';

/** Снимает снапшот и применяет оптимистичный патч ко всем кэшам списков и детали брони (I4). */
async function patchBookingCache(
  qc: QueryClient,
  id: string,
  updater: (booking: ResourceBooking) => ResourceBooking,
) {
  await qc.cancelQueries({ queryKey: calendarKeys.bookingsRoot() });
  await qc.cancelQueries({ queryKey: calendarKeys.booking(id) });
  const prevLists = qc.getQueriesData<ResourceBooking[]>({
    queryKey: calendarKeys.bookingsRoot(),
  });
  const prevDetail = qc.getQueryData<ResourceBooking>(calendarKeys.booking(id));
  qc.setQueriesData<ResourceBooking[]>({ queryKey: calendarKeys.bookingsRoot() }, (items) =>
    items?.map((item) => (item.id === id ? updater(item) : item)),
  );
  if (prevDetail) qc.setQueryData(calendarKeys.booking(id), updater(prevDetail));
  return { prevLists, prevDetail, id };
}

/** Откатывает оптимистичный патч брони при ошибке сервера. */
function rollbackBookingCache(
  qc: QueryClient,
  ctx?: {
    prevLists: [readonly unknown[], ResourceBooking[] | undefined][];
    prevDetail: ResourceBooking | undefined;
    id: string;
  },
) {
  if (!ctx) return;
  for (const [key, data] of ctx.prevLists) qc.setQueryData(key, data);
  if (ctx.prevDetail) qc.setQueryData(calendarKeys.booking(ctx.id), ctx.prevDetail);
}

/** Инвалидирует затронутые ключи после завершения мутации брони (вкл. связанные и серийные карточки). */
function settleBookingCache(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: calendarKeys.availabilityRoot() });
  void qc.invalidateQueries({ queryKey: calendarKeys.eventsRoot() });
  void qc.invalidateQueries({ queryKey: homeKeys.widgetQueries() });
  void qc.invalidateQueries({ queryKey: calendarKeys.meetingsRoot() });
  void qc.invalidateQueries({ queryKey: calendarKeys.bookingsRoot() });
  void qc.invalidateQueries({ queryKey: calendarKeys.bookingDetailRoot() });
  void qc.invalidateQueries({ queryKey: calendarKeys.resourcesRoot() });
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
      patchBookingCache(qc, id, (b) => ({
        ...b,
        status: body.decision === 'approve' ? 'confirmed' : 'rejected',
      })),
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
    onMutate: ({ id }) => patchBookingCache(qc, id, (b) => ({ ...b, status: 'cancelled' })),
    onError: (_err, _vars, ctx) => rollbackBookingCache(qc, ctx),
    onSettled: () => settleBookingCache(qc),
  });
}
