import { describe, expect, it } from 'vitest';

import {
  availabilityScale,
  dayLoads,
  dragPeriod,
  periodCaption,
  placePeriod,
  scaleBar,
} from './availability-scale.js';
import { slotAt } from './meeting-calendar.js';
import { workdaysInterval } from './meeting-layout.js';

const day = '2032-03-01';
const hours = (period = slotAt(day, 600, 60)) => availabilityScale({ ...period, allDay: false });

describe('Шкала занятости в окне встречи', () => {
  it('встреча внутри дня показывает окно 08–20 по часам и расширяет его под раннее или позднее время', () => {
    const scale = hours();
    expect(scale.span).toBe(12 * 3_600_000);
    expect(scale.lines).toHaveLength(11);
    expect(scale.labels.map((l) => l.text)).toEqual(
      Array.from({ length: 13 }, (_, i) => String(8 + i).padStart(2, '0')),
    );
    expect(scaleBar(scale, slotAt(day, 660, 180))).toEqual({ left: '25%', width: '25%' });
    const late = hours(slotAt(day, 420, 15 * 60));
    expect(late.span).toBe(15 * 3_600_000);
    expect(late.labels[0]?.text).toBe('07');
    expect(late.labels.at(-1)).toMatchObject({ text: '22', align: 'end' });
  });

  it('чип двигается и растягивается по четвертям часа и не выходит за окно шкалы', () => {
    const scale = hours();
    const period = slotAt(day, 600, 60);
    const minutes = (n: number) => n * 60_000;
    expect(dragPeriod(scale, period, 'move', minutes(52))).toEqual(slotAt(day, 645, 60));
    expect(dragPeriod(scale, period, 'move', minutes(-400))).toEqual(slotAt(day, 480, 60));
    expect(dragPeriod(scale, period, 'move', minutes(900))).toEqual(slotAt(day, 1140, 60));
    expect(dragPeriod(scale, period, 'end', minutes(40))).toEqual(slotAt(day, 600, 105));
    expect(dragPeriod(scale, period, 'end', minutes(-300))).toEqual(slotAt(day, 600, 15));
    expect(dragPeriod(scale, period, 'start', minutes(-70))).toEqual(slotAt(day, 525, 135));
    expect(dragPeriod(scale, period, 'start', minutes(300))).toEqual(slotAt(day, 645, 15));
    expect(placePeriod(scale, period, 0.3)).toEqual(slotAt(day, 690, 60));
    expect(placePeriod(scale, period, 0.99)).toEqual(slotAt(day, 1140, 60));
  });

  it('встреча на несколько дней раскладывается по дням, время на краях правится с шагом в час', () => {
    const trip = { ...workdaysInterval(day, '2032-03-04'), allDay: false };
    const scale = availabilityScale(trip);
    expect(scale).toMatchObject({ span: 4 * 24 * 3_600_000, days: 4, step: 3_600_000 });
    expect(availabilityScale({ ...workdaysInterval(day, '2032-03-02'), allDay: false }).step).toBe(
      1_800_000,
    );
    expect(scale.labels.map((l) => l.text)).toEqual(['Пн 1', 'Вт 2', 'Ср 3', 'Чт 4']);
    expect(scaleBar(scale, trip)).toEqual({ left: '9.375%', width: '84.375%' });
    expect(scaleBar(scale, slotAt('2032-03-05', 600))).toBeNull();
    expect(dragPeriod(scale, trip, 'end', -2.2 * 3_600_000).endsAt).toBe(
      '2032-03-04T13:00:00.000Z',
    );
    expect(dragPeriod(scale, trip, 'start', 3_600_000).startsAt).toBe('2032-03-01T07:00:00.000Z');
    expect(dragPeriod(scale, trip, 'move', 86_400_000)).toEqual({
      startsAt: '2032-03-01T12:00:00.000Z',
      endsAt: '2032-03-04T21:00:00.000Z',
    });
    expect(periodCaption(trip)).toBe('1 мар. 09:00 – 4 мар. 18:00');
  });

  it('по дням занятость складывается в ячейку дня без двойного счёта пересечений', () => {
    const trip = workdaysInterval(day, '2032-03-03');
    const scale = availabilityScale({ ...trip, allDay: false });
    const busy = [
      slotAt(day, 540, 30),
      slotAt('2032-03-02', 600, 120),
      slotAt('2032-03-02', 660, 120),
      slotAt('2032-03-03', 1200, 60),
    ];
    expect(dayLoads(scale, busy, trip)).toEqual([
      { index: 0, date: '1 мар.', minutes: 30, clash: true },
      { index: 1, date: '2 мар.', minutes: 180, clash: true },
      { index: 2, date: '3 мар.', minutes: 60, clash: false },
    ]);
  });

  it('подпись периода: часы для встречи внутри дня, «Весь день» и диапазон дат для целых дней', () => {
    expect(periodCaption({ ...slotAt(day, 720, 180), allDay: false })).toBe('1 мар. · 12:00–15:00');
    const whole = { startsAt: '2032-02-29T21:00:00.000Z', endsAt: '2032-03-01T21:00:00.000Z' };
    expect(periodCaption({ ...whole, allDay: true })).toBe('1 мар. · Весь день');
    expect(availabilityScale({ ...whole, allDay: true })).toMatchObject({ step: null, days: 0 });
    expect(periodCaption({ ...whole, endsAt: '2032-03-03T21:00:00.000Z', allDay: true })).toBe(
      '1 мар. – 3 мар.',
    );
  });
});
