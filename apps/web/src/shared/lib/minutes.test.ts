import { describe, expect, it } from 'vitest';

import {
  formatDuration,
  formatDurationClock,
  MAX_TIME_ENTRY_MINUTES,
  parseDuration,
  parseDurationDetailed,
} from './minutes.js';

describe('parseDuration (#311, #1265)', () => {
  it.each([
    ['1ч 30м', 90],
    ['1 ч', 60],
    ['45м', 45],
    ['45 мин', 45],
    ['45 мин.', 45],
    ['1 минута', 1],
    ['2 минуты', 2],
    ['5 минут', 5],
    ['2ч 45м', 165],
    ['2 часа 45 минут', 165],
    ['2 часа и 45 минут', 165],
    ['2ч, 45м', 165],
    ['2ч. 45м.', 165],
    ['2ч 45', 165],
    ['1ч30', 90],
    ['1h30', 90],
    ['1ч + 30м', 90],
    ['1ч + 2ч', 180],
    ['30м 2ч', 150],
    ['1,5ч', 90],
    ['1.5 ч', 90],
    ['2h', 120],
    ['2h 15m', 135],
    ['1д', 480],
    ['1 дн.', 480],
    ['1 день 2 часа', 600],
    ['0,5д', 240],
    ['1д 2ч 30м', 630],
    ['1н', 2400],
    ['1 нед 1д', 2880],
    ['1w', 2400],
    ['1:30', 90],
    ['0:45', 45],
    ['1:5', 65],
    ['100:30', 6030],
    ['2-45', 165],
    ['2 - 45', 165],
    ['0-30', 30],
    ['2/45', 165],
    ['2 / 30', 150],
    ['1.5', 90],
    ['1,5', 90],
    ['0,25', 15],
    ['2', 120],
    ['90', 90],
    ['  3ч15м ', 195],
  ])('%s → %i', (input, minutes) => {
    expect(parseDuration(input)).toBe(minutes);
  });

  it.each([
    '',
    '   ',
    'abc',
    '-5',
    '-1:30',
    '0',
    '0м',
    '0:00',
    '1:75',
    '2-75',
    '2/60',
    '2ч 75',
    '2ч 3ч',
    '1.5м',
    '30с',
    '45 сек',
    '1м 30с',
    '10s',
    'ч',
    '2ч 30м 10',
    '2ч abc',
  ])('%s → null', (input) => {
    expect(parseDuration(input)).toBeNull();
  });

  it('режим bareNumberMode="hours" и allowZero=true', () => {
    expect(parseDuration('24', { bareNumberMode: 'hours' })).toBe(1440);
    expect(parseDuration('0', { allowZero: true })).toBe(0);
    expect(parseDuration('0:00', { allowZero: true })).toBe(0);
    expect(parseDuration('0м', { allowZero: true })).toBe(0);
  });
});

describe('parseDurationDetailed: причины ошибок и подсказки (#1265)', () => {
  it('распознаёт переполнение минут, секунды, ноль и лимит', () => {
    expect(parseDurationDetailed('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseDurationDetailed('0м')).toEqual({ ok: false, reason: 'zero' });
    expect(parseDurationDetailed('1:75')).toEqual({ ok: false, reason: 'minutes_overflow' });
    expect(parseDurationDetailed('2-60')).toEqual({ ok: false, reason: 'minutes_overflow' });
    expect(parseDurationDetailed('2ч 75')).toEqual({ ok: false, reason: 'minutes_overflow' });
    expect(parseDurationDetailed('30с')).toEqual({ ok: false, reason: 'seconds_unsupported' });
    expect(parseDurationDetailed('1м 20 сек')).toEqual({
      ok: false,
      reason: 'seconds_unsupported',
    });
    expect(parseDurationDetailed('30ч', { maxMinutes: MAX_TIME_ENTRY_MINUTES })).toEqual({
      ok: false,
      reason: 'over_limit',
      parsedMinutes: 1800,
      maxMinutes: MAX_TIME_ENTRY_MINUTES,
    });
  });

  it('фиксирует ловушку табелей «1.30» / «1,45» в decimalClockHint', () => {
    const res = parseDurationDetailed('1.30');
    expect(res).toMatchObject({
      ok: true,
      minutes: 78,
      kind: 'decimal',
      decimalClockHint: { hours: 1, minutesPart: 30, clockMinutes: 90 },
    });

    // Однозначная дробь «1.5» не порождает ложной подсказки.
    const unambiguous = parseDurationDetailed('1.5');
    expect(unambiguous.ok && unambiguous.decimalClockHint).toBeUndefined();
  });

  it('отмечает использование рабочих дней и недель', () => {
    const day = parseDurationDetailed('1д 2ч');
    expect(day.ok && day.usedWorkday).toBe(true);
    expect(day.ok && day.minutes).toBe(600);

    const week = parseDurationDetailed('1н');
    expect(week.ok && week.usedWorkweek).toBe(true);
    expect(week.ok && week.minutes).toBe(2400);
  });
});

describe('parseDuration: предел планового времени (#1009)', () => {
  it('100 000 минут включительно — валидно', () => {
    expect(parseDuration('100000')).toBe(100_000);
    expect(parseDuration('1666ч 40м')).toBe(100_000);
  });

  it.each(['100001', '2000ч', '1667ч', '100001м'])('%s → null (больше предела)', (input) => {
    expect(parseDuration(input)).toBeNull();
  });
});

describe('formatDuration и formatDurationClock', () => {
  it('форматирует часы и минуты в деловую и табличную формы', () => {
    expect(formatDuration(90, 'ч', 'м')).toBe('1 ч 30 м');
    expect(formatDuration(120, 'ч', 'м')).toBe('2 ч');
    expect(formatDuration(45, 'ч', 'м')).toBe('45 м');
    expect(formatDurationClock(90)).toBe('1:30');
    expect(formatDurationClock(45)).toBe('0:45');
    expect(formatDurationClock(6000)).toBe('100:00');
  });
});
