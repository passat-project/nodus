import { describe, expect, it } from 'vitest';

import { buildTimeline, dayIndexOf, periodLabel, periodOf, shiftPeriod } from './timeline-scale.js';

describe('periodOf / shiftPeriod (#1097)', () => {
  it('день, неделя, месяц и год — целыми календарными периодами', () => {
    expect(periodOf('day', '2026-12-10')).toEqual({ from: '2026-12-10', to: '2026-12-10' });
    expect(periodOf('week', '2026-12-10')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(periodOf('month', '2026-12-10')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodOf('month', '2028-02-15')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(periodOf('year', '2026-12-10')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('листание переходит через границу года в обе стороны', () => {
    expect(shiftPeriod('month', '2026-12-10', 1)).toBe('2027-01-01');
    expect(shiftPeriod('month', '2027-01-20', -1)).toBe('2026-12-01');
    expect(shiftPeriod('week', '2026-12-10', 1)).toBe('2026-12-17');
    expect(shiftPeriod('day', '2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftPeriod('year', '2026-06-30', -1)).toBe('2025-06-01');
  });

  it('подписи периода (включая неделю на стыке месяцев и годов)', () => {
    expect(periodLabel('month', '2026-12-10')).toBe('Декабрь 2026');
    expect(periodLabel('week', '2026-12-10')).toBe('7 – 13 декабря 2026');
    expect(periodLabel('week', '2026-12-02')).toBe('30 ноября – 6 декабря 2026');
    expect(periodLabel('week', '2026-12-30')).toBe('28 декабря 2026 – 3 января 2027');
    expect(periodLabel('day', '2026-12-10')).toBe('10 декабря 2026 г.');
    expect(periodLabel('year', '2026-12-10')).toBe('2026');
  });
});

describe('buildTimeline', () => {
  it('месяц: дни по порядку, выходные отмечены', () => {
    const timeline = buildTimeline('month', '2026-12-10');
    expect(timeline.dayCount).toBe(31);
    expect(timeline.months).toEqual([
      { key: '2026-12', label: 'Декабрь', shortLabel: 'дек', startIndex: 0, span: 31 },
    ]);
    // 5 и 6 декабря 2026 — суббота и воскресенье.
    expect(
      timeline.days
        .filter((day) => day.weekend)
        .map((day) => day.day)
        .slice(0, 2),
    ).toEqual([5, 6]);
    expect(timeline.days[0]).toMatchObject({ date: '2026-12-01', index: 0, day: 1 });
  });

  it('неделя и год: месяцы стыкуются без разрывов', () => {
    const week = buildTimeline('week', '2026-11-11');
    expect(week.dayCount).toBe(7);
    expect(week.months.map((month) => [month.label, month.startIndex, month.span])).toEqual([
      ['Ноябрь', 0, 7],
    ]);
    const year = buildTimeline('year', '2028-03-03');
    expect(year.dayCount).toBe(366);
    expect(year.months).toHaveLength(12);
    expect(year.months[1]).toMatchObject({ label: 'Февраль', span: 29 });
  });

  it('положение даты на шкале считается и за её краями', () => {
    const timeline = buildTimeline('month', '2026-12-10');
    expect(dayIndexOf(timeline, '2026-12-01')).toBe(0);
    expect(dayIndexOf(timeline, '2026-12-31')).toBe(30);
    expect(dayIndexOf(timeline, '2026-11-28')).toBe(-3);
    expect(dayIndexOf(timeline, '2027-01-02')).toBe(32);
  });
});
