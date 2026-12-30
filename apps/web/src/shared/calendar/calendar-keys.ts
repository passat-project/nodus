import type {
  CalendarWindow,
  ListMeetingsQuery,
  ListResourceBookingsQuery,
  ListResourcesQuery,
  MeetingAvailabilityBody,
} from '@nodus/contracts';

/**
 * Единая фабрика ключей TanStack Query для модуля «Календарь и ресурсы» (#470).
 * Используется в хуках чтения, оптимистичных мутациях и WS-инвалидации.
 */
export const calendarKeys = {
  all: ['calendar'] as const,
  counters: () => ['calendar', 'counters'] as const,
  invitationsRoot: () => ['calendar', 'invitations'] as const,
  approvalRequestsRoot: () => ['calendar', 'approval-requests'] as const,
  eventsRoot: () => ['calendar', 'events'] as const,
  meetingsRoot: () => ['calendar', 'meeting'] as const,
  events: (query: ListMeetingsQuery) => ['calendar', 'events', query] as const,
  meetingRoot: (id: string) => ['calendar', 'meeting', id] as const,
  meeting: (id: string, occurrenceStart?: string) =>
    ['calendar', 'meeting', id, occurrenceStart ?? null] as const,
  availabilityRoot: () => ['calendar', 'availability'] as const,
  availability: (body: MeetingAvailabilityBody | null) =>
    ['calendar', 'availability', body] as const,
  deadlinesRoot: () => ['calendar', 'deadlines'] as const,
  deadlines: (range: CalendarWindow) => ['calendar', 'deadlines', range] as const,
  birthdaysRoot: () => ['calendar', 'birthdays'] as const,
  birthdays: (range: CalendarWindow) => ['calendar', 'birthdays', range] as const,
  typesRoot: () => ['calendar', 'types'] as const,
  types: (includeArchived = false) => ['calendar', 'types', { includeArchived }] as const,
  resourcesRoot: () => ['calendar', 'resources'] as const,
  resources: (filter?: ListResourcesQuery) => ['calendar', 'resources', filter ?? {}] as const,
  bookingsRoot: () => ['calendar', 'bookings'] as const,
  bookings: (filter: ListResourceBookingsQuery) => ['calendar', 'bookings', filter] as const,
  bookingDetailRoot: () => ['calendar', 'booking'] as const,
  booking: (id: string) => ['calendar', 'booking', id] as const,
  workCalendarRoot: () => ['calendar', 'work-calendar'] as const,
  workCalendarYear: (year: number) => ['calendar', 'work-calendar', 'year', year] as const,
  workCalendarRange: (from: string, to: string) =>
    ['calendar', 'work-calendar', 'range', from, to] as const,
};
