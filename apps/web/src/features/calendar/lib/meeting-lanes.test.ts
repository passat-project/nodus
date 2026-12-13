import { describe, expect, it } from 'vitest';
import type { MeetingInterval, MeetingSummary } from '@nodus/contracts';

import { groupByDay, isBanner, meetingDates, slotAt } from './meeting-calendar.js';
import { laneEntries, laneWindow, type LaneEntry } from './meeting-lanes.js';
import { proposedInterval, timeBlocks, workdaysInterval } from './meeting-layout.js';

// 6–12 декабря 2032: понедельник — воскресенье.
const week = meetingDates('week', '2032-12-08').dates;
const next = meetingDates('week', '2032-12-15').dates;
const meeting = (title: string, interval: MeetingInterval): MeetingSummary => ({
  ...interval,
  opaqueBusy: false,
  id: crypto.randomUUID(),
  occurrenceStart: interval.startsAt,
  title,
  allDay: false,
  repeating: false,
  isCompanyEvent: false,
  visibility: 'default',
  locationLabel: null,
  rsvpStatus: null,
  isOrganizer: true,
  canEdit: true,
});
const name = ({ content }: LaneEntry) =>
  content.kind === 'meeting'
    ? `${content.item.opaqueBusy ? 'Занято' : content.item.title}${content.state ? `:${content.state}` : ''}`
    : content.kind === 'deadline'
      ? `№${content.task.number}`
      : content.person.user.displayName;
const rows = (entries: LaneEntry[]) => entries.map((e) => [name(e), e.from, e.to, e.lane]);

const trip = meeting('Командировка', workdaysInterval('2032-12-07', '2032-12-09'));
const morning = meeting('Утро', slotAt('2032-12-08', 480, 30));
const evening = meeting('Вечер', slotAt('2032-12-08', 1020, 30));
const briefing = meeting('Планёрка', slotAt('2032-12-06', 540, 30));

describe('Дорожки строки дней: одна встреча — одна полоса', () => {
  it('встреча на несколько дней занимает одну дорожку во всех своих днях и стоит выше встреч дня', () => {
    const days = groupByDay(week, [evening, morning, trip, briefing]);
    expect(rows(laneEntries(days))).toEqual([
      ['Командировка', 1, 3, 0],
      ['Планёрка', 0, 0, 0],
      ['Утро', 2, 2, 1],
      ['Вечер', 2, 2, 2],
    ]);
  });

  it('между полосами и встречами дня идут дни рождения и сроки задач', () => {
    const user = { id: crypto.randomUUID(), displayName: 'Анна Воронина', avatarUrl: null };
    const days = groupByDay(
      week,
      [morning, trip],
      [{ id: 't', number: 41, title: 'Смета', deadline: slotAt('2032-12-08', 720).startsAt }],
      [{ date: '2032-12-08', user }],
    );
    expect(rows(laneEntries(days))).toEqual([
      ['Командировка', 1, 3, 0],
      ['Анна Воронина', 2, 2, 1],
      ['№41', 2, 2, 2],
      ['Утро', 2, 2, 3],
    ]);
  });

  it('на стыке недель полоса продолжается, а край, уходящий за строку, помечен', () => {
    const long = meeting('Выезд', workdaysInterval('2032-12-10', '2032-12-14'));
    const [head] = laneEntries(groupByDay(week, [long]));
    const [tail] = laneEntries(groupByDay(next, [long]));
    expect(head).toMatchObject({ from: 4, to: 6, before: false, after: true });
    expect(tail).toMatchObject({ from: 0, to: 1, before: true, after: false });
  });

  it('перенос: прежняя полоса остаётся следом, копия встаёт в очередь нового места целиком', () => {
    const days = groupByDay(week, [trip, morning, evening]);
    const incoming = { ...trip, ...proposedInterval({ mode: 'move', period: trip }, 2, 0) };
    expect(rows(laneEntries(days, { moving: trip, incoming }))).toEqual([
      ['Командировка:trace', 1, 3, 0],
      ['Командировка:slot', 3, 5, 1],
      ['Утро', 2, 2, 1],
      ['Вечер', 2, 2, 2],
    ]);
    // Пока курсор над исходным днём, копии нет: встреча просто бледнеет на месте.
    expect(rows(laneEntries(days, { moving: trip, incoming: null }))[0]).toEqual([
      'Командировка:trace',
      1,
      3,
      0,
    ]);
  });

  it('скрытые записи считаются по дням, а место переносимой встречи видно всегда', () => {
    const busy = [540, 600, 660, 720].map((minute, i) =>
      meeting(`Встреча ${i}`, slotAt('2032-12-08', minute, 30)),
    );
    const moved = meeting('Перенос', slotAt('2032-12-06', 780, 30));
    const days = groupByDay(week, [...busy, moved]);
    expect(laneWindow(laneEntries(days), 3, 7)).toMatchObject({
      hidden: [0, 0, 1, 0, 0, 0, 0],
      pinned: null,
      used: 3,
    });
    const incoming = { ...moved, ...slotAt('2032-12-08', 780, 30) };
    const window = laneWindow(laneEntries(days, { moving: moved, incoming }), 3, 7);
    expect(window.hidden).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(window.pinned && name(window.pinned)).toBe('Перенос:slot');
    expect(window.visible.map(name)).toContain('Перенос:slot');
    expect(window.visible.map(name)).not.toContain('Встреча 3');
  });

  it('в сетке часов встреча от суток и на весь день идёт полосой в шапке, а не блоками по дням', () => {
    const allDay = { ...meeting('Выходной', slotAt('2032-12-08', 0, 1440)), allDay: true };
    const overnight = meeting('Ночная смена', slotAt('2032-12-08', 1320, 240));
    expect([trip, allDay, overnight, morning].map(isBanner)).toEqual([true, true, false, false]);
    const days = groupByDay(week, [trip, allDay, overnight, morning]);
    expect(timeBlocks('2032-12-08', days[2]!.events).map((b) => [b.from, b.to])).toEqual([
      [480, 510],
      [1320, 1440],
    ]);
    expect(rows(laneEntries(days, null, isBanner))).toEqual([
      ['Командировка', 1, 3, 0],
      ['Выходной', 2, 2, 1],
    ]);
  });
});
