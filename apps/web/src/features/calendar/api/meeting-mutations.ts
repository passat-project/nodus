import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ui, type Meeting } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../../../shared/api-client.js';
import { homeKeys } from '../../../shared/api/home-keys.js';
import { invalidateNow } from '../../../shared/api/task-invalidate.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { calendarKeys } from '../../../shared/calendar/calendar-keys.js';
import {
  optimisticallyApply,
  reconcileMeeting,
  rollbackMeeting,
  type MeetingCommand,
} from './meeting-cache.js';

async function send(command: MeetingCommand) {
  const base = '/calendar/events';
  const { body } = command;
  if (command.kind === 'create') return api<Meeting>(base, { method: 'POST', body });
  const path = `${base}/${command.id}`;
  if (command.kind === 'update') return api<Meeting>(path, { method: 'PATCH', body });
  if (command.kind === 'rsvp') return api<Meeting>(`${path}/rsvp`, { method: 'POST', body });
  await api(`${path}/cancel`, { method: 'POST', body });
  return null;
}

export function useMeetingMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: send,
    onMutate: async (command) => {
      const userId = useAuthStore.getState().user?.id ?? '';
      return { userId, snapshot: await optimisticallyApply(qc, command, userId) };
    },
    onError: (error, _command, ctx) => {
      if (!ctx || ctx.userId !== useAuthStore.getState().user?.id) return;
      rollbackMeeting(qc, ctx.snapshot);
      toast.error(error instanceof ApiError ? error.message : ui.calendar.meetings.changeError);
    },
    onSuccess: (meeting, _command, ctx) => {
      if (!meeting || ctx.userId !== useAuthStore.getState().user?.id) return;
      reconcileMeeting(qc, ctx.snapshot.id, meeting);
    },
    onSettled: (_data, _error, command, ctx) => {
      if (ctx?.userId !== useAuthStore.getState().user?.id) return;
      const keys: (readonly unknown[])[] = [
        calendarKeys.eventsRoot(),
        calendarKeys.availabilityRoot(),
        homeKeys.widgetQueries(),
      ];
      if (command.kind !== 'create') keys.push(calendarKeys.meetingRoot(command.id));
      if (command.kind !== 'rsvp')
        keys.push(
          calendarKeys.bookingsRoot(),
          calendarKeys.bookingDetailRoot(),
          calendarKeys.resourcesRoot(),
        );
      for (const key of keys) void invalidateNow(qc, key);
    },
  });
}
