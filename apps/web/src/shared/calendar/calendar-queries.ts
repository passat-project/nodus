import { useContext } from 'react';
import {
  QueryClient,
  QueryClientContext,
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
} from '@tanstack/react-query';
import type {
  ListResourceBookingsQuery,
  ListResourceBookingsResponse,
  ListResourcesQuery,
  ListResourcesResponse,
  ListResourceTypesResponse,
  ResourceAvailabilityBody,
  ResourceAvailabilityResponse,
  ResourceBooking,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { calendarKeys } from './calendar-keys.js';

/** Сборка query string для GET-запросов без undefined-полей. */
function buildSearch(params: Record<string, string | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    qs.set(key, String(value));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

/** Запасной клиент для изолированных unit-тестов без QueryClientProvider (`enabled: false`). */
const FALLBACK_QUERY_CLIENT = new QueryClient();

export function resourceTypesOptions(includeArchived = false) {
  return queryOptions({
    queryKey: calendarKeys.types(includeArchived),
    queryFn: async () => {
      const res = await api<ListResourceTypesResponse>(
        `/resources/types${buildSearch({ includeArchived: includeArchived ? true : undefined })}`,
      );
      return res.items;
    },
    staleTime: 60_000,
  });
}

/** Список типов ресурсов (`GET /resources/types`). */
export function useResourceTypes(options?: { includeArchived?: boolean; enabled?: boolean }) {
  const client = useContext(QueryClientContext);
  return useQuery(
    {
      ...resourceTypesOptions(options?.includeArchived),
      enabled: Boolean(client) && (options?.enabled ?? true),
      placeholderData: keepPreviousData,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}

export function resourcesOptions(filter?: ListResourcesQuery) {
  return queryOptions({
    queryKey: calendarKeys.resources(filter),
    queryFn: async () => {
      const qs = buildSearch({
        typeId: filter?.typeId,
        status: filter?.status,
        ownerUserId: filter?.ownerUserId,
        includeArchived: filter?.includeArchived ? true : undefined,
      });
      const res = await api<ListResourcesResponse>(`/resources${qs}`);
      return res.items;
    },
    staleTime: 30_000,
  });
}

/** Список ресурсов компании (`GET /resources`). */
export function useResources(filter?: ListResourcesQuery, options?: { enabled?: boolean }) {
  return useQuery({
    ...resourcesOptions(filter),
    enabled: options?.enabled ?? true,
    placeholderData: keepPreviousData,
  });
}

export function resourceBookingsOptions(filter: ListResourceBookingsQuery) {
  return queryOptions({
    queryKey: calendarKeys.bookings(filter),
    queryFn: async () => {
      const qs = buildSearch({
        from: filter.from,
        to: filter.to,
        typeId: filter.typeId,
        resourceId: filter.resourceId,
        holderUserId: filter.holderUserId,
        ownerUserId: filter.ownerUserId,
        includeCancelled: filter.includeCancelled ? true : undefined,
        filterTree: filter.filterTree ? JSON.stringify(filter.filterTree) : undefined,
        viewId: filter.viewId,
      });
      const res = await api<ListResourceBookingsResponse>(`/resources/bookings${qs}`);
      return res.items;
    },
    staleTime: 15_000,
    gcTime: 5 * 60_000,
  });
}

/** Список бронирований ресурсов за временное окно (`GET /resources/bookings`). */
export function useResourceBookings(
  filter: ListResourceBookingsQuery,
  options?: { enabled?: boolean },
) {
  return useQuery({
    ...resourceBookingsOptions(filter),
    enabled: options?.enabled ?? true,
    placeholderData: keepPreviousData,
  });
}

/** Детальная карточка бронирования (`GET /resources/bookings/:id`). */
export function useResourceBooking(id: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: calendarKeys.booking(id),
    queryFn: () => api<ResourceBooking>(`/resources/bookings/${id}`),
    enabled: Boolean(id) && (options?.enabled ?? true),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

/** Живая проверка доступности ресурса и подсказка свободных окон (`POST /resources/availability`). */
export function useCheckResourceAvailability() {
  return useMutation({
    mutationFn: (body: ResourceAvailabilityBody) =>
      api<ResourceAvailabilityResponse>('/resources/availability', {
        method: 'POST',
        body,
      }),
  });
}
