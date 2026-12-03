import { describe, expect, it } from 'vitest';

import {
  companyTodayIso,
  computeDeltaPercent,
  resolvePeriodBounds,
  weekBucketStart,
} from './dashboard-period.js';

/** Юнит-тесты расчёта периодов и дельт BI-дашборда (#1201). */
describe('dashboard-period (#1201)', () => {
  it('resolvePeriodBounds считает текущее и сравнительное окно для 7d/30d и null для all', () => {
    const now = new Date('2026-12-02T12:00:00.000Z');
    const b30 = resolvePeriodBounds('30d', now);
    expect(b30.days).toBe(30);
    expect(b30.from?.toISOString()).toBe('2026-11-02T12:00:00.000Z');
    expect(b30.prevTo?.toISOString()).toBe('2026-11-02T12:00:00.000Z');
    expect(b30.prevFrom?.toISOString()).toBe('2026-10-03T12:00:00.000Z');

    const bAll = resolvePeriodBounds('all', now);
    expect(bAll.from).toBeNull();
    expect(bAll.prevFrom).toBeNull();
    expect(bAll.days).toBeNull();
  });

  it('computeDeltaPercent корректно обрабатывает рост, спад, нули и null', () => {
    expect(computeDeltaPercent(12, null)).toBeNull();
    expect(computeDeltaPercent(0, 0)).toBe(0);
    expect(computeDeltaPercent(5, 0)).toBe(100);
    expect(computeDeltaPercent(15, 10)).toBe(50);
    expect(computeDeltaPercent(5, 10)).toBe(-50);
  });

  it('weekBucketStart выравнивает дату на понедельник недели (UTC)', () => {
    // 2026-12-02 — среда; понедельник — 2026-11-30
    const bucket = weekBucketStart(new Date('2026-12-02T15:00:00.000Z'));
    expect(bucket).toEqual({ key: '2026-11-30', label: '30.11' });
    expect(companyTodayIso(new Date('2026-12-02T22:30:00.000Z'))).toBe('2026-12-03');
  });
});
