import { useQuery } from '@tanstack/react-query';
import type {
  CalendarInvitationsResponse,
  ResourceApprovalRequestsResponse,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { calendarKeys } from '../../../shared/calendar/calendar-keys.js';

/** Загружает список будущих неотвеченных приглашений на встречи (`GET /calendar/invitations`). */
export function useCalendarInvitations(enabled: boolean) {
  return useQuery({
    queryKey: calendarKeys.invitationsRoot(),
    queryFn: () => api<CalendarInvitationsResponse>('/calendar/invitations'),
    enabled,
    staleTime: 15_000,
  });
}

/** Загружает очередь ожидающих согласования заявок на ресурсы (`GET /resources/approval-requests`). */
export function useResourceApprovalRequests(enabled: boolean) {
  return useQuery({
    queryKey: calendarKeys.approvalRequestsRoot(),
    queryFn: () => api<ResourceApprovalRequestsResponse>('/resources/approval-requests'),
    enabled,
    staleTime: 15_000,
  });
}
