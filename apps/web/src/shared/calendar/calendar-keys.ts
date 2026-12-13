import type { ListResourceBookingsQuery, ListResourcesQuery } from '@nodus/contracts';

/**
 * Единая фабрика ключей TanStack Query для модуля «Календарь и ресурсы» (#470).
 * Используется в хуках чтения, оптимистичных мутациях и WS-инвалидации.
 */
export const calendarKeys = {
  all: ['calendar'] as const,
  typesRoot: () => ['calendar', 'types'] as const,
  types: (includeArchived = false) => ['calendar', 'types', { includeArchived }] as const,
  resourcesRoot: () => ['calendar', 'resources'] as const,
  resources: (filter?: ListResourcesQuery) => ['calendar', 'resources', filter ?? {}] as const,
  bookingsRoot: () => ['calendar', 'bookings'] as const,
  bookings: (filter: ListResourceBookingsQuery) => ['calendar', 'bookings', filter] as const,
  bookingDetailRoot: () => ['calendar', 'booking'] as const,
  booking: (id: string) => ['calendar', 'booking', id] as const,
};
