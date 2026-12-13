import type { MeetingInterval, MeetingItem, MeetingSummary } from '@nodus/contracts';

import { WORK_END_TIME, WORK_START_TIME } from '../../../shared/ui/timeline/timeline-hours.js';
import { isoToMinskParts, minskDateTimeToIso } from './booking-timeline.js';
import { meetingKey, slotAt, type CalendarDay } from './meeting-calendar.js';

export interface TimeBlock {
  item: MeetingItem;
  from: number;
  to: number;
  column: number;
  columns: number;
}

/** Независимые кластеры: встреча после пересечения снова занимает всю ширину. */
export function timeBlocks(date: string, items: MeetingItem[]): TimeBlock[] {
  const midnight = Date.parse(minskDateTimeToIso(date, '00:00'));
  const blocks = items
    .filter((m) => m.opaqueBusy || !m.allDay)
    .map((item) => {
      const from = Math.max(0, (Date.parse(item.startsAt) - midnight) / 60_000);
      const to = Math.min(1440, (Date.parse(item.endsAt) - midnight) / 60_000);
      return { item, from, to, column: 0, columns: 1 };
    })
    .sort((a, b) => a.from - b.from || b.to - a.to);
  const lanes: number[] = [];
  let start = 0;
  let until = 0;
  function finish(stop: number) {
    for (let i = start; i < stop; i++) blocks[i]!.columns = lanes.length;
    lanes.length = 0;
    start = stop;
  }
  blocks.forEach((block, i) => {
    if (block.from >= until) finish(i);
    const free = lanes.findIndex((end) => end <= block.from);
    block.column = free === -1 ? lanes.length : free;
    // Резервируем минимум под строку, не меняя реальное время короткой встречи.
    lanes[block.column] = Math.max(block.from + 20, block.to);
    until = Math.max(until, lanes[block.column]!);
  });
  finish(blocks.length);
  return blocks;
}

/** Протяжка включает обе ячейки. Координата конца не зависит от места нажатия внутри первой. */
export function selectedSlots(date: string, first: number, last: number) {
  const from = Math.min(first, last);
  return slotAt(date, from, Math.max(first, last) + 30 - from);
}

/** Протяжка по дням месяца: с начала рабочего дня первой даты до конца рабочего дня последней. */
export function workdaysInterval(first: string, last: string): MeetingInterval {
  const [from, to] = first <= last ? [first, last] : [last, first];
  return {
    startsAt: minskDateTimeToIso(from, WORK_START_TIME),
    endsAt: minskDateTimeToIso(to, WORK_END_TIME),
  };
}

export function proposedInterval(
  gesture: { mode: 'move' | 'resize'; period: MeetingInterval },
  days: number,
  minutes: number,
): MeetingInterval {
  const delta = Math.round(minutes / 15) * 15;
  const step = (days * 1440 + delta) * 60_000;
  const start = Date.parse(gesture.period.startsAt);
  const end = Date.parse(gesture.period.endsAt);
  return {
    startsAt: new Date(gesture.mode === 'move' ? start + step : start).toISOString(),
    endsAt: new Date(
      gesture.mode === 'move' ? end + step : Math.max(start + 15 * 60_000, end + step),
    ).toISOString(),
  };
}

/**
 * Перенос встречи в месяце на `shift` дней: в новых днях она встаёт в очередь по времени начала.
 * В остальных днях прежняя запись остаётся на месте — как след, откуда встречу забрали.
 */
export function moveInDays(
  days: CalendarDay[],
  item: MeetingSummary,
  shift: number,
): CalendarDay[] {
  const moved = { ...item, ...proposedInterval({ mode: 'move', period: item }, shift, 0) };
  const key = meetingKey(item);
  const start = Date.parse(moved.startsAt);
  const from = isoToMinskParts(moved.startsAt).date;
  const to = isoToMinskParts(new Date(Date.parse(moved.endsAt) - 1).toISOString()).date;
  return days.map((day) => {
    if (day.date < from || day.date > to) return day;
    const events = day.events.filter((event) => meetingKey(event) !== key);
    const index = events.findIndex((event) => Date.parse(event.startsAt) > start);
    events.splice(index < 0 ? events.length : index, 0, moved);
    return { ...day, events, incoming: moved };
  });
}
