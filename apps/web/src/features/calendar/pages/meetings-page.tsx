import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Permission, ui, type MeetingInterval, type UserRef } from '@nodus/contracts';

import { useModuleEnabled } from '../../../shared/api/module-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import { warmMeetingNeighbors } from '../api/calendar-prefetch.js';
import { useMeetingLayers, useMeetings } from '../api/meeting-queries.js';
import { useCalendarWindow, useWarmCalendarWindows } from '../api/use-calendar-window.js';
import { CalendarLoadStatus } from '../components/calendar-load-status.js';
import { CalendarToolbar } from '../components/meetings/calendar-toolbar.js';
import { MEETING_LIST, MeetingList } from '../components/meetings/meeting-list.js';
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
  readLayers,
  shiftMeetingPeriod,
  type CalendarControls,
  type Layer,
  type MeetingView,
} from '../lib/meeting-calendar.js';

const clock = () => isoToMinskParts(new Date().toISOString());

export function MeetingsPage({ search }: { search: Record<string, unknown> }) {
  const me = useAuthStore((s) => s.user);
  const canRead = me?.permissions.includes(Permission.DIRECTORY_READ) ?? false;
  const tasks = useModuleEnabled('tasks', 'tasks');
  const [now, setNow] = useState(clock);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(clock()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const mobile = useIsMobile();
  const root = useRef<HTMLDivElement>(null);
  const width = useElementWidth(root);
  const compact = mobile || (width > 0 && width < 840);
  const [colleague, selectColleague] = useState<UserRef | null>(null);
  const [draft, setDraft] = useState<MeetingInterval | null>(null);
  const storageKey = `nodus-calendar-layers-v1:${me?.id ?? ''}`;
  const [layers, setLayers] = useState(() => readLayers(storageKey));
  const toolbar = useListToolbar(MEETING_LIST);
  const query = useDebouncedValue(toolbar.query.trim(), 230, { immediateWhenEmpty: true });
  const navigate = useNavigate();
  const target = isValidIsoDay(search.date) ? search.date : now.date;
  const targetView = MEETING_VIEWS.find((v) => v === search.view) ?? 'week';
  const { dates, range } = useMemo(() => meetingDates(targetView, target), [target, targetView]);
  const meetings = useMeetings({
    ...range,
    view: targetView,
    includeMine: layers.mine,
    includeCompany: layers.company,
    colleagueId: colleague?.id,
    search: query || undefined,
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
      days: groupByDay(dates, items, extras.deadlines, extras.birthdays),
    };
  }, [target, targetView, meetings.data, dates, extras.deadlines, extras.birthdays, colleague?.id]);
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
  useWarmCalendarWindows(
    waiting || failed || query || toolbar.query || !me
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
  const go = (date: string, mode: MeetingView = targetView) => {
    void navigate({
      to: '/calendar',
      replace: true,
      search: (prev) => ({
        ...prev,
        date: date === now.date ? undefined : date,
        view: mode === 'week' ? undefined : mode,
      }),
    });
  };
  const controls: CalendarControls = {
    anchor,
    view,
    today: now.date,
    layers,
    colleague,
    selectColleague,
    navigate: go,
    shift: (dir) => go(shiftMeetingPeriod(targetView, target, dir)),
    toggle: (layer) => {
      const next = { ...layers, [layer]: !layers[layer] };
      setLayers(next);
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* Настройки действуют до закрытия страницы. */
      }
    },
    create: (date, interval) => setDraft(interval ?? initialInterval(date)),
  };
  const visibleLayers: Layer[] = ['mine', 'company'];
  if (tasks) visibleLayers.push('deadlines');
  if (canRead) visibleLayers.push('birthdays');
  const t = ui.calendar.meetings;

  return (
    <div ref={root} className="relative flex h-full min-h-0 flex-1 bg-card" data-calendar-meetings>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <CalendarToolbar
          calendar={controls}
          toolbar={toolbar}
          compact={compact}
          canRead={canRead}
          userId={me?.id ?? ''}
          layers={visibleLayers}
          items={items}
          ready={toolbar.query.trim() === query && !waiting && !failed}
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
              onNext={() => void meetings.fetchNextPage()}
            />
          ) : view === 'month' ? (
            <MonthGrid days={days} calendar={controls} />
          ) : (
            <TimeGrid days={days} calendar={controls} time={now.time} />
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
    </div>
  );
}
