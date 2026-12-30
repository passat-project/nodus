import { describe, expect, it } from 'vitest';

import {
  buildDurationYAxis,
  formatDashboardValue,
  resolveDurationAxisBounds,
  resolveTargetForFormat,
} from './dashboard-value-format.js';

describe('dashboard-value-format (#2070)', () => {
  it('formatDashboardValue форматирует длительности в «Ч ч М м», а обычные числа с единицей', () => {
    expect(formatDashboardValue(0, 'duration_minutes')).toBe('0 м');
    expect(formatDashboardValue(45, 'duration_minutes')).toBe('45 м');
    expect(formatDashboardValue(120, 'duration_minutes')).toBe('2 ч');
    expect(formatDashboardValue(138, 'duration_minutes')).toBe('2 ч 18 м');
    expect(formatDashboardValue(138, 'duration_minutes', 'ч')).toBe('2 ч 18 м');
    expect(formatDashboardValue(12.5, undefined, 'МБ')).toBe('12,5 МБ');
    expect(formatDashboardValue(42, undefined, '')).toBe('42');
  });

  it('resolveTargetForFormat переводит часовую цель в минуты только для duration_minutes', () => {
    expect(resolveTargetForFormat(undefined, 'duration_minutes')).toBeUndefined();
    expect(resolveTargetForFormat(8, 'duration_minutes')).toBe(480);
    expect(resolveTargetForFormat(1.5, 'duration_minutes')).toBe(90);
    expect(resolveTargetForFormat(100, undefined)).toBe(100);
  });

  it('resolveDurationAxisBounds подбирает шаги без дробных часов', () => {
    expect(resolveDurationAxisBounds(0)).toEqual({ min: 0, max: 60, interval: 60 });
    expect(resolveDurationAxisBounds(45)).toEqual({ min: 0, max: 50, interval: 10 });
    expect(resolveDurationAxisBounds(138)).toEqual({ min: 0, max: 150, interval: 30 });
    expect(resolveDurationAxisBounds(360)).toEqual({ min: 0, max: 360, interval: 60 });
    expect(resolveDurationAxisBounds(498)).toEqual({ min: 0, max: 600, interval: 120 });
    expect(resolveDurationAxisBounds(2400)).toEqual({ min: 0, max: 2400, interval: 600 });
    // Сверхбольшие диапазоны (> 1000 ч × 6) остаются кратны целым часам.
    const huge = resolveDurationAxisBounds(500_000);
    expect(huge.interval % 60).toBe(0);
    expect(huge.max).toBeGreaterThanOrEqual(500_000);
  });

  it('buildDurationYAxis формирует ось с человекочитаемыми подписями', () => {
    const axis = buildDurationYAxis(138, { fontSize: 11 }, '#ddd');
    expect(axis.min).toBe(0);
    expect(axis.max).toBe(150);
    expect(axis.interval).toBe(30);
    expect(axis.axisLabel.formatter(0)).toBe('0 м');
    expect(axis.axisLabel.formatter(30)).toBe('30 м');
    expect(axis.axisLabel.formatter(90)).toBe('1 ч 30 м');
    expect(axis.axisLabel.formatter(120)).toBe('2 ч');
  });
});
