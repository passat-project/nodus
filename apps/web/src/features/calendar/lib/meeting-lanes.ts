import { calendarDayNumber, type MeetingItem, type MeetingSummary } from '@nodus/contracts';

import { meetingKey, meetingSpan, type CalendarDay } from './meeting-calendar.js';

/** Перенос встречи: исходная запись и её копия на новом месте, пока курсор над другим днём. */
export interface LaneMove {
  moving: MeetingSummary;
  incoming: MeetingSummary | null;
}

export type LaneContent =
  | { kind: 'meeting'; item: MeetingItem; state?: 'trace' | 'slot' }
  | { kind: 'deadline'; task: CalendarDay['deadlines'][number] }
  | { kind: 'birthday'; person: CalendarDay['birthdays'][number] };

/** Запись в строке дней: одна встреча — одна полоса, сколько бы дней строки она ни занимала. */
export interface LaneEntry {
  key: string;
  /** Колонки строки, обе включительно. */
  from: number;
  to: number;
  lane: number;
  /** Началась до строки или продолжается после неё: этот край рисуется без скругления. */
  before: boolean;
  after: boolean;
  content: LaneContent;
}

type Draft = { entry: LaneEntry; order: [rank: number, start: number, end: number] };

/**
 * Раскладка записей строки подряд идущих дней (неделя месяца, шапка недели, один день) по дорожкам.
 *
 * Порядок один для всех дней строки: сначала встречи на несколько дней — по началу, длинные
 * раньше, — затем дни рождения, сроки задач и встречи одного дня по времени. Каждая запись
 * занимает верхнюю дорожку, свободную на всех её днях, поэтому полоса не «прыгает» между днями.
 * При переносе исходная встреча остаётся на месте следом, а копия встаёт в очередь на новом.
 */
export function laneEntries(
  days: CalendarDay[],
  move?: LaneMove | null,
  include: (item: MeetingItem) => boolean = () => true,
): LaneEntry[] {
  const first = days[0]!.date;
  const last = days[days.length - 1]!.date;
  const base = calendarDayNumber(first);
  const moving = move ? meetingKey(move.moving) : null;
  const meetings = new Set<MeetingItem>();
  for (const day of days) for (const item of day.events) if (include(item)) meetings.add(item);
  if (move?.incoming) meetings.add(move.incoming);

  const drafts: Draft[] = [];
  const seen = new Map<string, number>();
  for (const item of meetings) {
    const span = meetingSpan(item);
    if (span.last < first || span.first > last) continue;
    const slot = item === move?.incoming;
    const id = `${meetingKey(item)}${slot ? ':slot' : ''}`;
    const repeat = seen.get(id) ?? 0;
    seen.set(id, repeat + 1);
    drafts.push({
      entry: {
        key: repeat ? `${id}#${repeat}` : id,
        from: Math.max(0, calendarDayNumber(span.first) - base),
        to: Math.min(days.length - 1, calendarDayNumber(span.last) - base),
        lane: 0,
        before: span.first < first,
        after: span.last > last,
        content: {
          kind: 'meeting',
          item,
          state: slot ? 'slot' : moving && meetingKey(item) === moving ? 'trace' : undefined,
        },
      },
      order: [
        span.first === span.last ? 3 : 0,
        Date.parse(item.startsAt),
        -Date.parse(item.endsAt),
      ],
    });
  }
  days.forEach((day, column) => {
    const single = { from: column, to: column, lane: 0, before: false, after: false };
    day.birthdays.forEach((person, index) =>
      drafts.push({
        entry: {
          ...single,
          key: `birthday:${person.user.id}:${day.date}`,
          content: { kind: 'birthday', person },
        },
        order: [1, index, 0],
      }),
    );
    for (const task of day.deadlines)
      drafts.push({
        entry: { ...single, key: `deadline:${task.id}`, content: { kind: 'deadline', task } },
        order: [2, Date.parse(task.deadline), task.number],
      });
  });
  drafts.sort(
    (a, b) =>
      a.order[0] - b.order[0] ||
      a.order[1] - b.order[1] ||
      a.order[2] - b.order[2] ||
      a.entry.key.localeCompare(b.entry.key),
  );

  const taken: boolean[][] = [];
  return drafts.map(({ entry }) => {
    let lane = 0;
    for (;;) {
      const row = (taken[lane] ??= []);
      let free = true;
      for (let column = entry.from; column <= entry.to; column += 1) free &&= !row[column];
      if (free) {
        for (let column = entry.from; column <= entry.to; column += 1) row[column] = true;
        return { ...entry, lane };
      }
      lane += 1;
    }
  });
}

/**
 * Что из раскладки видно при `limit` дорожках. Скрытые записи считаются по дням — для «Ещё N».
 * Место переносимой встречи видно всегда: если оно не попало в видимые дорожки, его показывают
 * в строке «Ещё» (`pinned`), а счётчики под ним на время переноса прячутся.
 */
export function laneWindow(entries: LaneEntry[], limit: number, columns: number) {
  const hidden = Array.from({ length: columns }, () => 0);
  let pinned: LaneEntry | null = null;
  for (const entry of entries) {
    if (entry.lane < limit) continue;
    if (entry.content.kind === 'meeting' && entry.content.state === 'slot') pinned = entry;
    else for (let column = entry.from; column <= entry.to; column += 1) hidden[column]! += 1;
  }
  if (pinned) for (let column = pinned.from; column <= pinned.to; column += 1) hidden[column] = 0;
  return {
    visible: entries.filter((entry) => entry.lane < limit || entry === pinned),
    hidden,
    pinned,
    /** Сколько дорожек занято на самом деле — шапке недели лишние строки не нужны. */
    used: Math.min(
      limit,
      entries.reduce((max, entry) => Math.max(max, entry.lane + 1), 0),
    ),
  };
}
