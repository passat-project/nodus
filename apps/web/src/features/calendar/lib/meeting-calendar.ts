import {
  calendarDayCount,
  shiftCalendarDate,
  ui,
  type CalendarBirthdays,
  type CalendarDeadlines,
  type ListMeetingsQuery,
  type MeetingInterval,
  type MeetingItem,
  type UserRef,
} from '@nodus/contracts';

import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { minutesToTime, timeToMinutes } from '../../../shared/ui/timeline/timeline-hours.js';
import { periodOf, shiftPeriod } from '../../../shared/ui/timeline/timeline-scale.js';
import { isoToMinskParts, minskDateTimeToIso } from './booking-timeline.js';

export type MeetingView = ListMeetingsQuery['view'];
export const MEETING_VIEWS: readonly MeetingView[] = ['day', 'week', 'month', 'list'];
export const DEFAULT_LAYERS = { mine: true, company: true, deadlines: false, birthdays: false };
export type Layers = typeof DEFAULT_LAYERS;
export type Layer = keyof Layers;
export interface CalendarDay {
  date: string;
  weekend: boolean;
  events: MeetingItem[];
  deadlines: CalendarDeadlines['items'];
  birthdays: CalendarBirthdays['items'];
}

export interface CalendarControls {
  view: MeetingView;
  anchor: string;
  today: string;
  layers: Layers;
  colleague: UserRef | null;
  toggle: (layer: Layer) => void;
  selectColleague: (colleague: UserRef | null) => void;
  navigate: (date: string, view?: MeetingView) => void;
  shift: (direction: -1 | 1) => void;
  create: (date: string, interval?: MeetingInterval) => void;
}

export function readLayers(key: string): Layers {
  const layers = { ...DEFAULT_LAYERS };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Layers>;
    for (const k of Object.keys(layers) as Layer[]) {
      if (typeof saved?.[k] === 'boolean') layers[k] = saved[k];
    }
  } catch {
    return layers;
  }
  return layers;
}

export function meetingDates(view: MeetingView, anchor: string) {
  const month = periodOf('month', anchor);
  const { from, to } =
    view === 'month'
      ? { from: periodOf('week', month.from).from, to: periodOf('week', month.to).to }
      : view === 'list'
        ? { from: anchor, to: shiftCalendarDate(anchor, 29) }
        : periodOf(view, anchor);
  return {
    dates: Array.from({ length: calendarDayCount(from, to) }, (_, i) => shiftCalendarDate(from, i)),
    range: {
      from: minskDateTimeToIso(from, '00:00'),
      to: minskDateTimeToIso(shiftCalendarDate(to, 1), '00:00'),
    },
  };
}

export function shiftMeetingPeriod(view: MeetingView, anchor: string, direction: -1 | 1) {
  return view === 'list'
    ? shiftCalendarDate(anchor, direction * 30)
    : shiftPeriod(view, anchor, direction);
}

export function groupByDay(
  dates: string[],
  items: MeetingItem[],
  deadlines: CalendarDay['deadlines'] = [],
  birthdays: CalendarDay['birthdays'] = [],
): CalendarDay[] {
  const days = new Map<string, CalendarDay>();
  for (const date of dates)
    days.set(date, {
      date,
      weekend: [0, 6].includes(new Date(date).getUTCDay()),
      events: [],
      deadlines: [],
      birthdays: [],
    });
  for (const event of items) {
    const from = isoToMinskParts(event.startsAt).date;
    const end = isoToMinskParts(new Date(Date.parse(event.endsAt) - 1).toISOString()).date;
    for (
      let date = from < dates[0]! ? dates[0]! : from;
      date <= end && days.has(date);
      date = shiftCalendarDate(date, 1)
    ) {
      days.get(date)?.events.push(event);
    }
  }
  for (const task of deadlines) days.get(isoToMinskParts(task.deadline).date)?.deadlines.push(task);
  for (const person of birthdays) days.get(person.date)?.birthdays.push(person);
  return [...days.values()];
}

export function initialInterval(date: string, now = new Date()): MeetingInterval {
  const current = isoToMinskParts(now.toISOString());
  const minutes =
    current.date === date ? (Math.floor(timeToMinutes(current.time) / 30) + 1) * 30 : 9 * 60;
  const start = Date.parse(minskDateTimeToIso(date, '00:00')) + Math.max(8 * 60, minutes) * 60_000;
  return {
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + 3_600_000).toISOString(),
  };
}

export function slotAt(date: string, minute: number, duration = 60): MeetingInterval {
  const startsAt = minskDateTimeToIso(date, minutesToTime(minute));
  return { startsAt, endsAt: new Date(Date.parse(startsAt) + duration * 60_000).toISOString() };
}

export function meetingKey(item: MeetingItem) {
  return item.opaqueBusy
    ? `busy:${item.startsAt}:${item.endsAt}`
    : `${item.id}:${item.occurrenceStart}`;
}

export function openMeeting(item: MeetingItem) {
  if (!item.id || item.id.startsWith('temp-') || (item.opaqueBusy && !item.canAdminCancel)) return;
  openCardViaBridge({
    kind: 'meeting',
    id: item.id,
    occurrenceStart: item.opaqueBusy ? item.startsAt : item.occurrenceStart,
  });
}

export function eventLabel(item: MeetingItem) {
  return item.opaqueBusy ? ui.calendar.meetings.busy : item.title;
}

export function eventTime(item: MeetingInterval & { allDay?: boolean }) {
  if (item.allDay) return ui.calendar.meetings.allDay;
  return `${isoToMinskParts(item.startsAt).time}–${isoToMinskParts(item.endsAt).time}`;
}

export function eventTone(item: MeetingItem) {
  if (item.opaqueBusy || item.rsvpStatus === 'declined')
    return 'border-muted-foreground/40 bg-muted text-muted-foreground';
  if (item.isCompanyEvent) return 'border-chart-2/60 bg-chart-2/10 text-foreground';
  if (item.visibility === 'private') return 'border-chart-3/60 bg-chart-3/10 text-foreground';
  return 'border-primary/55 bg-primary/10 text-foreground';
}
