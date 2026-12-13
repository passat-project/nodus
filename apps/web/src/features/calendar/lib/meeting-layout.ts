import type { MeetingInterval, MeetingItem } from '@nodus/contracts';

import { minskDateTimeToIso } from './booking-timeline.js';
import { slotAt } from './meeting-calendar.js';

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

export type TimeGesture =
  | { mode: 'create'; date: string; minute: number }
  | { mode: 'move' | 'resize'; period: MeetingInterval };

export function proposedInterval(
  gesture: TimeGesture,
  days: number,
  minutes: number,
): MeetingInterval {
  const delta = Math.round(minutes / 15) * 15;
  if (gesture.mode === 'create') {
    const from = Math.max(0, gesture.minute + Math.min(0, delta));
    const to = Math.min(1440, gesture.minute + Math.max(15, delta));
    return slotAt(gesture.date, from, to - from);
  }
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
