import { describe, expect, it } from 'vitest';

import {
  buildTimeline,
  dayIndexOf,
  periodLabel,
  periodLabelSamples,
  periodOf,
  rangeLabel,
  shiftPeriod,
} from './timeline-scale.js';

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

  it('подписи периода: неделя на стыке месяцев и годов пишется цифрами, чтобы не обрезаться', () => {
    expect(periodLabel('month', '2026-12-10')).toBe('Декабрь 2026');
    expect(periodLabel('week', '2026-12-10')).toBe('7–13 декабря 2026');
    expect(periodLabel('week', '2026-12-02')).toBe('30.11.26 – 06.12.26');
    expect(periodLabel('week', '2026-12-30')).toBe('28.12.26 – 03.01.27');
    expect(periodLabel('day', '2026-12-10')).toBe('10 декабря 2026');
    expect(periodLabel('year', '2026-12-10')).toBe('2026');
  });

  it('произвольный диапазон: внутри месяца словами, иначе цифрами, один день — датой', () => {
    expect(rangeLabel('2026-01-30', '2026-02-28')).toBe('30.01.26 – 28.02.26');
    expect(rangeLabel('2026-09-01', '2026-09-30')).toBe('1–30 сентября 2026');
    expect(rangeLabel('2026-09-05', '2026-09-05')).toBe('5 сентября 2026');
  });

  it('образцы ширины покрывают любую подпись своего масштаба', () => {
    const longest = (scale: 'day' | 'week' | 'month' | 'year') =>
      Math.max(...periodLabelSamples(scale, '2026-06-15').map((label) => label.length));
    for (let month = 1; month <= 12; month += 1) {
      const anchor = `2026-${String(month).padStart(2, '0')}-27`;
      for (const scale of ['day', 'week', 'month', 'year'] as const)
        expect(periodLabel(scale, anchor).length).toBeLessThanOrEqual(longest(scale));
    }
    expect(periodLabelSamples('month', '2026-06-15')).toContain('Сентябрь 2026');
    expect(periodLabelSamples('week', '2026-06-15')).toContain('30.11.26 – 06.12.26');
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
