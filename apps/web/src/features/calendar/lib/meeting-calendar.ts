import {
  calendarDayCount,
  formatWorkCalendarDayLabel,
  formatWorkCalendarShortLabel,
  resolveWorkCalendarDay,
  shiftCalendarDate,
  ui,
  type CalendarBirthdays,
  type CalendarDeadlines,
  type ListMeetingsQuery,
  type MeetingInterval,
  type MeetingItem,
  type UserRef,
  type WorkCalendarMap,
} from '@nodus/contracts';

import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { minutesToTime, timeToMinutes } from '../../../shared/ui/timeline/timeline-hours.js';
import { periodLabel, periodOf, shiftPeriod } from '../../../shared/ui/timeline/timeline-scale.js';
import { formatBookingBarPeriod, isoToMinskParts, minskDateTimeToIso } from './booking-timeline.js';

export type MeetingView = ListMeetingsQuery['view'];
export const MEETING_VIEWS: readonly MeetingView[] = ['day', 'week', 'month', 'list'];
export const DEFAULT_LAYERS = { mine: true, company: true, deadlines: false, birthdays: false };
export type Layers = typeof DEFAULT_LAYERS;
export type Layer = keyof Layers;
export interface CalendarDay {
  date: string;
  /** Является ли день выходным с учётом производственного календаря (сб/вс без переноса + праздники). */
  weekend: boolean;
  /** Явный праздник или перенесённый нерабочий день. */
  holiday?: boolean;
  /** Рабочая суббота/воскресенье по переносу. */
  workdayOverride?: boolean;
  /** Полная подпись праздника или переноса для тултипа и шапки дня. */
  calendarNote?: string | null;
  /** Короткая подпись праздника или переноса для ячейки месяца. */
  calendarShortNote?: string | null;
  events: MeetingItem[];
  deadlines: CalendarDeadlines['items'];
  birthdays: CalendarBirthdays['items'];
}

export interface CalendarControls {
  view: MeetingView;
  anchor: string;
  today: string;
  colleague: UserRef | null;
  selectColleague: (colleague: UserRef | null) => void;
  navigate: (date: string, view?: MeetingView) => void;
  /** Явный выбор основного режима в тулбаре с сохранением в настройках (#1520). */
  selectView?: (view: MeetingView) => void;
  shift: (direction: -1 | 1) => void;
  create: (date: string, interval?: MeetingInterval) => void;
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
  workCalendar?: WorkCalendarMap,
): CalendarDay[] {
  const days = new Map<string, CalendarDay>();
  for (const date of dates) {
    const resolved = resolveWorkCalendarDay(date, workCalendar);
    days.set(date, {
      date,
      weekend: resolved.isDayOff,
      holiday: resolved.isHolidayOverride,
      workdayOverride: resolved.isWorkdayOverride,
      calendarNote: formatWorkCalendarDayLabel(resolved.override),
      calendarShortNote: formatWorkCalendarShortLabel(resolved.override),
      events: [],
      deadlines: [],
      birthdays: [],
    });
  }
  for (const event of items) {
    const { first, last } = meetingSpan(event);
    for (
      let date = first < dates[0]! ? dates[0]! : first;
      date <= last && days.has(date);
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

/** Первый и последний день встречи: окончание ровно в полночь относится к предыдущему дню. */
export function meetingSpan({ startsAt, endsAt }: MeetingInterval) {
  const end = Math.max(Date.parse(startsAt), Date.parse(endsAt) - 1);
  return {
    first: isoToMinskParts(startsAt).date,
    last: isoToMinskParts(new Date(end).toISOString()).date,
  };
}

/**
 * Встреча на весь день или от суток и дольше (включая чужие занятые блоки коллеги).
 * В сетке часов она идёт полосой в шапке, а не блоками во всю высоту каждого дня.
 */
export function isBanner(item: MeetingItem) {
  return (
    Date.parse(item.endsAt) - Date.parse(item.startsAt) >= 86_400_000 ||
    (!item.opaqueBusy && item.allDay)
  );
}

export function meetingKey(item: MeetingItem) {
  return item.opaqueBusy
    ? `busy:${item.startsAt}:${item.endsAt}`
    : `${item.id}:${item.occurrenceStart}`;
}

/** Открывает карточку встречи по мосту, сохраняя исходный `occurrenceStart` для приватных слотов. */
export function openMeeting(item: MeetingItem) {
  if (!item.id || item.id.startsWith('temp-') || (item.opaqueBusy && !item.canAdminCancel)) return;
  openCardViaBridge({
    kind: 'meeting',
    id: item.id,
    occurrenceStart: item.opaqueBusy
      ? (item.occurrenceStart ?? item.startsAt)
      : item.occurrenceStart,
  });
}

export function eventLabel(item: MeetingItem) {
  return item.opaqueBusy ? ui.calendar.meetings.busy : item.title;
}

export function eventTime(item: MeetingInterval & { allDay?: boolean }) {
  if (item.allDay) return ui.calendar.meetings.allDay;
  return `${isoToMinskParts(item.startsAt).time}–${isoToMinskParts(item.endsAt).time}`;
}

const shortDay = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const fullDay = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Время для подсказки: в пределах дня — часы, у встречи на несколько дней — даты её краёв
 *  (с полным годом `ДД.ММ.ГГГГ`, если край лежит в другом году, #2078). */
export function eventPeriod(item: MeetingInterval & { allDay?: boolean }, now: Date = new Date()) {
  const { first, last } = meetingSpan(item);
  if (first === last) return eventTime(item);
  const nowYear = isoToMinskParts(now.toISOString()).date.slice(0, 4);
  const day = (date: string) =>
    date.slice(0, 4) !== nowYear
      ? fullDay.format(new Date(date))
      : shortDay.format(new Date(date)).replace('.', '');
  if (item.allDay) return ui.common.weekRange(day(first), day(last));
  const end = isoToMinskParts(item.endsAt);
  return ui.common.weekRange(
    `${day(first)} ${isoToMinskParts(item.startsAt).time}`,
    `${day(end.date)} ${end.time}`,
  );
}

/** Когда встреча, одной строкой: в карточке, в первом сообщении чата и в описании задачи. */
export function meetingWhen(meeting: MeetingInterval & { allDay?: boolean }) {
  if (!meeting.allDay) return formatBookingBarPeriod(meeting.startsAt, meeting.endsAt).full;
  const { first, last } = meetingSpan(meeting);
  const dates =
    first === last
      ? periodLabel('day', first)
      : ui.common.weekRange(periodLabel('day', first), periodLabel('day', last));
  return `${dates} · ${ui.calendar.meetings.allDay}`;
}

/** Постоянная ссылка на карточку встречи: открывает календарь с этим вхождением серии. */
export function meetingLink(meeting: { id: string; occurrenceStart: string }) {
  const occurrence = encodeURIComponent(meeting.occurrenceStart);
  return `${window.location.origin}/calendar?cards=meeting:${meeting.id}&occ=${occurrence}`;
}

export function eventTone(item: MeetingItem) {
  if (item.opaqueBusy || item.rsvpStatus === 'declined')
    return 'border-muted-foreground/40 bg-muted text-muted-foreground';
  if (item.isCompanyEvent) return 'border-chart-2/60 bg-chart-2/10 text-foreground';
  if (item.visibility === 'private') return 'border-chart-3/60 bg-chart-3/10 text-foreground';
  return 'border-primary/55 bg-primary/10 text-foreground';
}
