import { useMemo } from 'react';
import type { FilterGroup } from '@nodus/contracts';

import {
  useResourceBookings,
  useResources,
  useResourceTypes,
  useWorkCalendarRange,
} from '../../../shared/calendar/calendar-api.js';
import {
  buildTimeline,
  periodOf,
  shiftPeriod,
} from '../../../shared/ui/timeline/timeline-scale.js';
import type { ResourcesViewState } from '../lib/calendar-view-state.js';
import { resourceWindow, warmBookingNeighbors } from './calendar-prefetch.js';
import { useCalendarWindow, useWarmCalendarWindows } from './use-calendar-window.js';

export function useResourceWindow(
  target: ResourcesViewState,
  userId?: string,
  serverFilter?: { filterTree?: FilterGroup | null; viewId?: string },
) {
  const typesQuery = useResourceTypes();
  const resourcesQuery = useResources();
  const bookingsQuery = useResourceBookings(resourceWindow(target, userId, serverFilter));
  const waiting = !!(
    typesQuery.isPending ||
    resourcesQuery.isPending ||
    bookingsQuery.isPending ||
    bookingsQuery.isPlaceholderData
  );
  const failed = !!(typesQuery.isError || resourcesQuery.isError || bookingsQuery.isError);
  const current = useMemo(
    () => ({
      view: target,
      bookings: bookingsQuery.data ?? [],
      types: typesQuery.data ?? [],
      resources: resourcesQuery.data ?? [],
    }),
    [target, bookingsQuery.data, typesQuery.data, resourcesQuery.data],
  );
  const { frame, holding, cold, slow } = useCalendarWindow(current, userId ?? '', waiting, failed);
  const scale = frame.view.scale === 'list' ? 'week' : frame.view.scale;
  const periodBounds = useMemo(
    () => periodOf(scale, frame.view.anchor),
    [scale, frame.view.anchor],
  );
  const workCalendar = useWorkCalendarRange(periodBounds.from, periodBounds.to);
  const timeline = useMemo(
    () => buildTimeline(scale, frame.view.anchor, workCalendar.map),
    [scale, frame.view.anchor, workCalendar.map],
  );
  useWarmCalendarWindows(
    waiting || failed || !userId || serverFilter?.filterTree || serverFilter?.viewId
      ? null
      : JSON.stringify([target, userId]),
    (client) => warmBookingNeighbors(client, target, userId!),
  );
  return {
    ...frame,
    timeline,
    slow,
    failed,
    holding,
    cold,
    shift: (dir: -1 | 1) =>
      shiftPeriod(target.scale === 'list' ? 'week' : target.scale, target.anchor, dir),
    retry: () => {
      if (typesQuery.isError) void typesQuery.refetch();
      if (resourcesQuery.isError) void resourcesQuery.refetch();
      if (bookingsQuery.isError) void bookingsQuery.refetch();
    },
  };
}
