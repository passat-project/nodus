import { describe, expect, it } from 'vitest';

import { formatDurationMinutes, splitDurationMinutes } from './duration-format.js';

describe('formatDurationMinutes (#2070)', () => {
  it('форматирует нулевые, минутные, часовые и комбинированные длительности', () => {
    expect(formatDurationMinutes(0)).toBe('0 м');
    expect(formatDurationMinutes(1)).toBe('1 м');
    expect(formatDurationMinutes(45)).toBe('45 м');
    expect(formatDurationMinutes(60)).toBe('1 ч');
    expect(formatDurationMinutes(120)).toBe('2 ч');
    expect(formatDurationMinutes(138)).toBe('2 ч 18 м');
    expect(formatDurationMinutes(498)).toBe('8 ч 18 м');
    expect(formatDurationMinutes(1500)).toBe('25 ч');
  });

  it('округляет дробные минуты и корректно обрабатывает отрицательные и некорректные значения', () => {
    expect(formatDurationMinutes(59.6)).toBe('1 ч');
    expect(formatDurationMinutes(137.5)).toBe('2 ч 18 м');
    expect(formatDurationMinutes(-75)).toBe('−1 ч 15 м');
    expect(formatDurationMinutes(-15)).toBe('−15 м');
    expect(formatDurationMinutes(-120)).toBe('−2 ч');
    expect(formatDurationMinutes(Number.NaN)).toBe('0 м');
    expect(formatDurationMinutes(Number.POSITIVE_INFINITY)).toBe('0 м');
  });

  it('splitDurationMinutes возвращает структурированные компоненты', () => {
    expect(splitDurationMinutes(138)).toEqual({ negative: false, hours: 2, minutes: 18 });
    expect(splitDurationMinutes(-60)).toEqual({ negative: true, hours: 1, minutes: 0 });
    expect(splitDurationMinutes(0)).toEqual({ negative: false, hours: 0, minutes: 0 });
  });
});
