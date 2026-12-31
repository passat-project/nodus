import { useMemo } from 'react';
import { CalendarDays, Lock, Repeat2 } from 'lucide-react';
import {
  DEFAULT_CALENDAR_TIMEZONE,
  isWorkCalendarDayOff,
  ui,
  type MeetingItem,
  type WorkCalendarMap,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { DataTable, type DataTableField } from '../../../../shared/views/data-table.js';
import { isoToMinskParts } from '../../lib/booking-timeline.js';
import {
  eventLabel,
  eventTime,
  meetingKey,
  meetingSpan,
  openMeeting,
} from '../../lib/meeting-calendar.js';
import { MEETING_LIST } from '../../lib/meeting-filters.js';

const t = ui.calendar.meetings;
const fmt = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: DEFAULT_CALENDAR_TIMEZONE,
});
const fmtWithYear = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: DEFAULT_CALENDAR_TIMEZONE,
});
const shortDay = new Intl.DateTimeFormat('ru-RU', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const fullDay = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Форматирует одиночный день встречи с полным годом `ДД.ММ.ГГГГ`, если год отличается от текущего (#2078). */
function formatSingleMeetingDay(startsAt: string, dayIso: string, nowYear: string): string {
  const start = new Date(startsAt);
  return dayIso.slice(0, 4) !== nowYear ? fmtWithYear.format(start) : fmt.format(start);
}

/** Дата строки списка: у встречи на несколько дней — её первый и последний день
 *  (с полным годом `ДД.ММ.ГГГГ`, если дата относится к другому году, #2078). */
function dates(item: MeetingItem) {
  const { first, last } = meetingSpan(item);
  const nowYear = isoToMinskParts(new Date().toISOString()).date.slice(0, 4);
  if (first === last) {
    return formatSingleMeetingDay(item.startsAt, first, nowYear);
  }
  const formatEdge = (iso: string) =>
    iso.slice(0, 4) !== nowYear ? fullDay.format(new Date(iso)) : shortDay.format(new Date(iso));
  const end = formatEdge(last);
  return first.slice(0, 7) === last.slice(0, 7) && first.slice(0, 4) === nowYear
    ? ui.common.dayRange(Number(first.slice(-2)), end)
    : ui.common.weekRange(formatEdge(first), end);
}

function title(item: MeetingItem) {
  const Icon =
    item.opaqueBusy || item.visibility === 'private'
      ? Lock
      : item.repeating
        ? Repeat2
        : CalendarDays;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon
        className={cn(
          'size-[0.8rem] shrink-0 text-muted-foreground',
          !item.opaqueBusy && item.isCompanyEvent && 'text-chart-2',
        )}
      />
      <span className="min-w-0 truncate text-sm font-medium" title={eventLabel(item)}>
        {eventLabel(item)}
      </span>
    </span>
  );
}

export const meetingColumns: DataTableField<MeetingItem>[] = [
  {
    id: 'date',
    label: t.date,
    defaultWidth: 120,
    defaultVisible: true,
    render: (m) => <span className="text-sm tabular-nums">{dates(m)}</span>,
  },
  {
    id: 'time',
    label: t.time,
    defaultWidth: 128,
    defaultVisible: true,
    render: (m) => <span className="font-mono text-xs tabular-nums">{eventTime(m)}</span>,
  },
  {
    id: 'event',
    label: t.event,
    defaultWidth: 260,
    defaultVisible: true,
    locked: true,
    render: title,
  },
  {
    id: 'location',
    label: t.place,
    defaultWidth: 200,
    defaultVisible: true,
    render: (m) => !m.opaqueBusy && m.locationLabel,
  },
  {
    id: 'rsvp',
    label: t.response,
    defaultWidth: 140,
    defaultVisible: true,
    render: (m) =>
      m.opaqueBusy ? null : m.isOrganizer ? (
        t.organizer
      ) : m.rsvpStatus === 'pending' ? (
        <span className="text-primary">{t.rsvp.pending}</span>
      ) : m.rsvpStatus ? (
        t.answer[m.rsvpStatus]
      ) : (
        t.companyEvent
      ),
  },
];

export function MeetingList({
  mobile,
  items,
  more,
  loading,
  workCalendar,
  onNext,
}: {
  mobile: boolean;
  items: MeetingItem[];
  more: boolean;
  loading: boolean;
  workCalendar?: WorkCalendarMap;
  onNext: () => void;
}) {
  const columns = useMemo<DataTableField<MeetingItem>[]>(
    () =>
      meetingColumns.map((col) =>
        col.id !== 'date'
          ? col
          : {
              ...col,
              render: (m) => {
                const startDay = isoToMinskParts(m.startsAt).date;
                const dayOff = isWorkCalendarDayOff(startDay, workCalendar);
                return (
                  <span className={cn('text-sm tabular-nums', dayOff && 'text-danger')}>
                    {dates(m)}
                  </span>
                );
              },
            },
      ),
    [workCalendar],
  );

  if (mobile)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        {items.map((m, index) => {
          const prev = items[index - 1];
          const dayIso = isoToMinskParts(m.startsAt).date;
          const nowYear = isoToMinskParts(new Date().toISOString()).date.slice(0, 4);
          const dayOff = isWorkCalendarDayOff(dayIso, workCalendar);
          return (
            <div key={meetingKey(m)}>
              {!prev || isoToMinskParts(prev.startsAt).date !== dayIso ? (
                <h3
                  className={cn(
                    'pt-4 pb-1 text-sm font-semibold',
                    dayOff ? 'text-danger' : 'text-muted-foreground',
                  )}
                >
                  {formatSingleMeetingDay(m.startsAt, dayIso, nowYear)}
                </h3>
              ) : null}
              <button
                type="button"
                onClick={() => openMeeting(m)}
                className="flex w-full items-center gap-3 border-b border-border/60 py-3 text-left"
              >
                <span className="font-mono text-xs tabular-nums">{eventTime(m)}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium break-words">
                  {eventLabel(m)}
                  {!m.opaqueBusy && m.locationLabel ? (
                    <span className="text-xs text-muted-foreground">{m.locationLabel}</span>
                  ) : null}
                  {!m.opaqueBusy && m.rsvpStatus === 'pending' ? (
                    <span className="text-xs text-primary">{t.rsvp.pending}</span>
                  ) : null}
                </span>
              </button>
            </div>
          );
        })}
        {!items.length ? (
          <p className="p-6 text-center text-sm text-muted-foreground">{t.empty}</p>
        ) : null}
        {more ? (
          <button
            type="button"
            disabled={loading}
            className="w-full p-3 text-sm text-primary"
            onClick={onNext}
          >
            {t.loadMore}
          </button>
        ) : null}
      </div>
    );
  return (
    <div className="min-h-0 flex-1">
      <DataTable<MeetingItem>
        defs={columns}
        viewKey={MEETING_LIST}
        rows={items}
        label={t.title}
        selectable={false}
        rowKey={meetingKey}
        onOpenRow={openMeeting}
        emptyTitle={t.empty}
        hasNextPage={more}
        isFetchingNextPage={loading}
        onLoadMore={onNext}
      />
    </div>
  );
}
