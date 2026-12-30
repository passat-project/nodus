import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Permission, ui, type MeetingInterval, type UserRef } from '@nodus/contracts';

import { useCalendarCounters } from '../../../shared/api/calendar-counters.js';
import { useWorkCalendarRange } from '../../../shared/calendar/calendar-api.js';
import { useModuleEnabled } from '../../../shared/api/module-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { coerceBooleanFilterTree } from '../../../shared/views/coerce-boolean-filter-tree.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { warmMeetingNeighbors } from '../api/calendar-prefetch.js';
import { useMeetingLayers, useMeetings } from '../api/meeting-queries.js';
import { useCalendarWindow, useWarmCalendarWindows } from '../api/use-calendar-window.js';
import { CalendarLoadStatus } from '../components/calendar-load-status.js';
import { CalendarSettingsDialog } from '../components/dialogs/calendar-settings-dialog.js';
import { InvitationsDialog } from '../components/dialogs/invitations-dialog.js';
import { CalendarToolbar } from '../components/meetings/calendar-toolbar.js';
import { MeetingList } from '../components/meetings/meeting-list.js';
import { MonthGrid } from '../components/meetings/month-grid.js';
import { TimeGrid } from '../components/meetings/time-grid.js';
import { MeetingFormDialog } from '../components/planner/meeting-form-dialog.js';
import { isoToMinskParts } from '../lib/booking-timeline.js';
import { isValidIsoDay } from '../lib/calendar-view-state.js';
import {
  MEETING_VIEWS,
  groupByDay,
  initialInterval,
  meetingDates,
  shiftMeetingPeriod,
  type CalendarControls,
  type Layer,
  type MeetingView,
} from '../lib/meeting-calendar.js';
import {
  MEETING_BOOLEAN_FIELDS,
  MEETING_DEFAULT_VISIBLE_FIELDS,
  MEETING_LIST,
  calendarLayers,
  meetingPresets,
  useMeetingFilterDefs,
} from '../lib/meeting-filters.js';

const todayDate = () => isoToMinskParts(new Date().toISOString()).date;

export function MeetingsPage({ search }: { search: Record<string, unknown> }) {
  const me = useAuthStore((s) => s.user);
  const canRead = me?.permissions.includes(Permission.DIRECTORY_READ) ?? false;
  const tasks = useModuleEnabled('tasks', 'tasks');
  // Страница перерисовывается только при смене календарного дня (минутная линия живёт в TimeGrid).
  const [today, setToday] = useState(todayDate);
  useEffect(() => {
    const sync = () => {
      if (document.hidden) return;
      const next = todayDate();
      setToday((prev) => (prev === next ? prev : next));
    };
    const timer = window.setInterval(sync, 60_000);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  const mobile = useIsMobile();
  const root = useRef<HTMLDivElement>(null);
  const width = useElementWidth(root);
  const compact = mobile || (width > 0 && width < 840);
  const narrow = mobile || (width > 0 && width < 520);
  const [colleague, selectColleague] = useState<UserRef | null>(null);
  const [draft, setDraft] = useState<MeetingInterval | null>(null);
  const [invitationsOpen, setInvitationsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { data: counters } = useCalendarCounters();
  const visibleLayers = useMemo<Layer[]>(() => {
    const list: Layer[] = ['mine', 'company'];
    if (tasks) list.push('deadlines');
    if (canRead) list.push('birthdays');
    return list;
  }, [canRead, tasks]);
  const filterDefs = useMeetingFilterDefs(visibleLayers);
  const toolbar = useFilterWorkspace({
    viewKey: MEETING_LIST,
    entity: 'meeting',
    defs: filterDefs,
    builtinPresets: meetingPresets,
    defaultVisibleFields: MEETING_DEFAULT_VISIBLE_FIELDS,
  });
  const serverFilterTree = useMemo(
    () => coerceBooleanFilterTree(toolbar.serverFilter.filterTree, MEETING_BOOLEAN_FIELDS),
    [toolbar.serverFilter.filterTree],
  );
  const layers = calendarLayers(toolbar.filters);
  const query = useDebouncedValue(toolbar.query.trim(), 230, { immediateWhenEmpty: true });
  const navigate = useNavigate();
  const preferredView = useUiPrefsStore((s) => s.personal.calendarView) ?? 'week';
  const setCalendarView = useUiPrefsStore((s) => s.setCalendarView);
  const target = isValidIsoDay(search.date) ? search.date : today;
  const targetView = MEETING_VIEWS.find((v) => v === search.view) ?? preferredView;
  const { dates, range } = useMemo(() => meetingDates(targetView, target), [target, targetView]);
  const workCalendar = useWorkCalendarRange(dates[0], dates.at(-1));
  const meetings = useMeetings({
    ...range,
    view: targetView,
    includeMine: layers.mine,
    includeCompany: layers.company,
    colleagueId: colleague?.id,
    search: query || undefined,
    filterTree: serverFilterTree ?? undefined,
    viewId: toolbar.serverFilter.viewId,
  });
  const deadlines = tasks && layers.deadlines;
  const birthdays = canRead && layers.birthdays;
  const extras = useMeetingLayers(range, deadlines, birthdays);
  const waiting = meetings.isPending || meetings.isPlaceholderData || extras.waiting;
  const failed = meetings.isError || extras.error;
  const current = useMemo(() => {
    const items = meetings.data?.pages.flatMap((page) => page.items) ?? [];
    return {
      anchor: target,
      view: targetView,
      items,
      colleagueId: colleague?.id,
      days: groupByDay(dates, items, extras.deadlines, extras.birthdays, workCalendar.map),
    };
  }, [
    target,
    targetView,
    meetings.data,
    dates,
    extras.deadlines,
    extras.birthdays,
    colleague?.id,
    workCalendar.map,
  ]);
  const { frame, holding, cold, slow } = useCalendarWindow(
    current,
    `${me?.id}:${canRead}:${tasks}`,
    waiting,
    failed,
  );
  const { anchor, view } = frame;
  // При смене сотрудника оставляем свою сетку, но сразу убираем занятость предыдущего.
  const { items, days } = useMemo(() => {
    if (frame.colleagueId === colleague?.id) return frame;
    const own = frame.items.filter((item) => !item.opaqueBusy);
    return {
      items: own,
      days: frame.days.map((day) => ({
        ...day,
        events: day.events.filter((item) => !item.opaqueBusy),
      })),
    };
  }, [frame, colleague?.id]);
  // При поиске и активных серверных фильтрах прогрев соседних периодов не нужен.
  useWarmCalendarWindows(
    waiting ||
      failed ||
      query ||
      toolbar.query ||
      serverFilterTree ||
      toolbar.serverFilter.viewId ||
      !me
      ? null
      : JSON.stringify([me.id, target, targetView, layers, deadlines, birthdays, colleague?.id]),
    (client) =>
      warmMeetingNeighbors(
        client,
        target,
        targetView,
        { ...layers, deadlines, birthdays },
        colleague?.id,
      ),
  );
  const go = (
    date: string,
    mode: MeetingView = targetView,
    savedView: MeetingView = preferredView,
  ) => {
    void navigate({
      to: '/calendar',
      replace: true,
      search: (prev) => ({
        ...prev,
        date: date === today ? undefined : date,
        view: mode === savedView ? undefined : mode,
      }),
    });
  };
  const controls: CalendarControls = {
    anchor,
    view,
    today,
    colleague,
    selectColleague,
    navigate: go,
    selectView: (mode) => {
      // Явный выбор режима в тулбаре запоминается для следующих открытий (#1520).
      setCalendarView(mode);
      go(target, mode, mode);
    },
    shift: (dir) => go(shiftMeetingPeriod(targetView, target, dir)),
    create: (date, interval) => setDraft(interval ?? initialInterval(date)),
  };
  const t = ui.calendar.meetings;

  return (
    <div ref={root} className="relative flex h-full min-h-0 flex-1 bg-card" data-calendar-meetings>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <CalendarToolbar
          calendar={controls}
          toolbar={toolbar}
          filterDefs={filterDefs}
          compact={compact}
          narrow={narrow}
          canRead={canRead}
          userId={me?.id ?? ''}
          items={items}
          ready={toolbar.query.trim() === query && !waiting && !failed}
          invitationsUnread={counters?.invitations}
          onOpenInvitations={() => setInvitationsOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        <CalendarLoadStatus
          slow={slow}
          failed={failed}
          retry={() => {
            if (meetings.isError) void meetings.refetch();
            extras.retry();
          }}
        />
        {query && !failed && !waiting && !items.length && view !== 'list' ? (
          <p
            role="status"
            className="absolute top-28 left-1/2 z-40 -translate-x-1/2 rounded-lg bg-muted px-3 py-2 text-sm"
          >
            {t.noResults}
          </p>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col" aria-busy={waiting} inert={holding || cold}>
          {cold || (failed && !holding) ? null : view === 'list' ? (
            <MeetingList
              items={items}
              mobile={mobile}
              more={meetings.hasNextPage}
              loading={meetings.isFetchingNextPage}
              workCalendar={workCalendar.map}
              onNext={() => void meetings.fetchNextPage()}
            />
          ) : view === 'month' ? (
            <MonthGrid days={days} calendar={controls} />
          ) : (
            <TimeGrid days={days} calendar={controls} />
          )}
        </div>
      </div>
      {draft ? (
        <MeetingFormDialog
          interval={draft}
          initialGuest={colleague}
          onClose={() => setDraft(null)}
        />
      ) : null}
      <InvitationsDialog open={invitationsOpen} onClose={() => setInvitationsOpen(false)} />
      <CalendarSettingsDialog
        open={settingsOpen}
        initialYear={Number(anchor.slice(0, 4))}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
