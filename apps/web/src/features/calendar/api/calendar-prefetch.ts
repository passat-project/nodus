import type { QueryClient } from '@tanstack/react-query';
import {
  Permission,
  shiftCalendarDate,
  type AuthUser,
  type FilterGroup,
  type ListResourceBookingsQuery,
} from '@nodus/contracts';

import { isModuleEnabledFor } from '../../../shared/api/module-available.js';
import {
  resourceBookingsOptions,
  resourcesOptions,
  resourceTypesOptions,
} from '../../../shared/calendar/calendar-queries.js';
import { getCurrentUserId } from '../../../shared/lib/current-user-id.js';
import { isMobileViewport } from '../../../shared/lib/use-mobile.js';
import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';
import { periodOf, shiftPeriod } from '../../../shared/ui/timeline/timeline-scale.js';
import {
  computeInitialFilterState,
  readCachedWorkspace,
} from '../../../shared/views/filter-workspace-helpers.js';
import { isoToMinskParts, minskDateTimeToIso } from '../lib/booking-timeline.js';
import {
  isValidIsoDay,
  parseResourcesView,
  type ResourcesViewState,
} from '../lib/calendar-view-state.js';
import {
  MEETING_VIEWS,
  meetingDates,
  shiftMeetingPeriod,
  type Layers,
  type MeetingView,
} from '../lib/meeting-calendar.js';
import { MEETING_LIST, calendarLayers, meetingPresets } from '../lib/meeting-filters.js';
import { birthdayOptions, deadlineOptions, meetingOptions } from './meeting-queries.js';

const directions = [-1, 1] as const;

export function resourceWindow(
  view: ResourcesViewState,
  userId?: string,
  serverFilter?: { filterTree?: FilterGroup | null; viewId?: string },
): ListResourceBookingsQuery {
  const scale = view.scale === 'list' ? 'week' : view.scale;
  const period = periodOf(scale, view.anchor);
  return {
    from: minskDateTimeToIso(period.from, '00:00'),
    to: minskDateTimeToIso(shiftCalendarDate(period.to, 1), '00:00'),
    ...(view.typeId ? { typeId: view.typeId } : {}),
    ...(view.preset === 'my_bookings' && userId ? { holderUserId: userId } : {}),
    ...(view.preset === 'my_trips' && userId ? { ownerUserId: userId } : {}),
    ...(serverFilter?.filterTree ? { filterTree: serverFilter.filterTree } : {}),
    ...(serverFilter?.viewId ? { viewId: serverFilter.viewId } : {}),
  };
}

function warmBookings(client: QueryClient, view: ResourcesViewState, userId: string) {
  return client.prefetchQuery(resourceBookingsOptions(resourceWindow(view, userId)));
}

function warmMeetings(
  client: QueryClient,
  anchor: string,
  view: MeetingView,
  layers: Layers,
  colleagueId?: string,
) {
  const { range } = meetingDates(view, anchor);
  return Promise.all([
    client.prefetchInfiniteQuery(
      meetingOptions({
        ...range,
        view,
        includeMine: layers.mine,
        includeCompany: layers.company,
        colleagueId,
      }),
    ),
    layers.deadlines && client.prefetchQuery(deadlineOptions(range)),
    layers.birthdays && client.prefetchQuery(birthdayOptions(range)),
  ]);
}

/** Не разворачиваем бесконечную ленту: прогревается только первая страница списка. */
export function warmMeetingNeighbors(
  client: QueryClient,
  anchor: string,
  view: MeetingView,
  layers: Layers,
  colleagueId?: string,
) {
  const requests = directions.map((step) =>
    warmMeetings(client, shiftMeetingPeriod(view, anchor, step), view, layers, colleagueId),
  );
  if (view !== 'month') requests.push(warmMeetings(client, anchor, 'month', layers, colleagueId));
  return Promise.all(requests);
}

export function warmBookingNeighbors(
  client: QueryClient,
  view: ResourcesViewState,
  userId: string,
) {
  const scale = view.scale === 'list' ? 'week' : view.scale;
  const requests = directions.map((dir) =>
    warmBookings(client, { ...view, anchor: shiftPeriod(scale, view.anchor, dir) }, userId),
  );
  if (scale !== 'month') requests.push(warmBookings(client, { ...view, scale: 'month' }, userId));
  return Promise.all(requests);
}

export async function prefetchCalendarEntry(
  client: QueryClient,
  user: AuthUser,
  search: Record<string, unknown>,
  options?: { singleWindow?: boolean },
) {
  const today = isoToMinskParts(new Date().toISOString()).date;
  const anchor = isValidIsoDay(search.date) ? search.date : today;
  const preferredView = useUiPrefsStore.getState().personal.calendarView ?? 'week';
  const view = MEETING_VIEWS.find((v) => v === search.view) ?? preferredView;
  const resourceView = parseResourcesView(search, today, isMobileViewport() ? 'list' : 'day');
  if (search.tab === 'resources') {
    await Promise.all([
      client.prefetchQuery(resourceTypesOptions()),
      client.prefetchQuery(resourcesOptions()),
      warmBookings(client, resourceView, user.id),
      !options?.singleWindow &&
        resourceView.scale !== 'month' &&
        warmBookings(client, { ...resourceView, scale: 'month' }, user.id),
    ]);
    return;
  }
  const cached = readCachedWorkspace(getCurrentUserId() ?? user.id, MEETING_LIST);
  const layers = calendarLayers(computeInitialFilterState(cached, MEETING_LIST, meetingPresets));
  layers.deadlines &&= isModuleEnabledFor('tasks', 'tasks', user.modules);
  layers.birthdays &&= user.permissions.includes(Permission.DIRECTORY_READ);
  await Promise.all([
    warmMeetings(client, anchor, view, layers),
    !options?.singleWindow && view !== 'month' && warmMeetings(client, anchor, 'month', layers),
  ]);
}
