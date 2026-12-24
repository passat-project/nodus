import { describe, expect, it } from 'vitest';

import {
  companyTodayIso,
  computeDeltaPercent,
  resolvePeriodBounds,
  resolveWeekBounds,
  toCompanyDateBounds,
  weekBucketStart,
} from './dashboard-period.js';

/** Юнит-тесты расчёта периодов, календарных границ и дельт BI-дашборда (#1201, #1466). */
describe('dashboard-period (#1201, #1466)', () => {
  const now = new Date('2026-12-02T12:00:00.000Z');

  it('resolvePeriodBounds считает текущее и сравнительное окно для 7d, 30d, 90d, 365d', () => {
    const b7 = resolvePeriodBounds('7d', now);
    expect(b7.days).toBe(7);
    expect(b7.from?.toISOString()).toBe('2026-11-25T12:00:00.000Z');
    expect(b7.prevTo?.toISOString()).toBe('2026-11-25T12:00:00.000Z');
    expect(b7.prevFrom?.toISOString()).toBe('2026-11-18T12:00:00.000Z');

    const b30 = resolvePeriodBounds('30d', now);
    expect(b30.days).toBe(30);
    expect(b30.from?.toISOString()).toBe('2026-11-02T12:00:00.000Z');
    expect(b30.prevFrom?.toISOString()).toBe('2026-10-03T12:00:00.000Z');

    const b90 = resolvePeriodBounds('90d', now);
    expect(b90.days).toBe(90);
    expect(b90.from?.toISOString()).toBe('2026-09-03T12:00:00.000Z');
    expect(b90.prevFrom?.toISOString()).toBe('2026-06-05T12:00:00.000Z');

    const b365 = resolvePeriodBounds('365d', now);
    expect(b365.days).toBe(365);
    expect(b365.from?.toISOString()).toBe('2025-12-02T12:00:00.000Z');
    expect(b365.prevFrom?.toISOString()).toBe('2024-12-02T12:00:00.000Z');
  });

  it('resolvePeriodBounds корректно считает all, this_month и prev_month с учётом пояса компании', () => {
    const bAll = resolvePeriodBounds('all', now);
    expect(bAll).toEqual({ from: null, to: now, prevFrom: null, prevTo: null, days: null });

    // 2026-11-30 21:30 UTC = 2026-12-01 00:30 по Минску (1-е число в 00:30, без инверсии from > to).
    const minskDecStart = new Date('2026-11-30T21:30:00.000Z');
    const thisMonth = resolvePeriodBounds('this_month', minskDecStart);
    expect(thisMonth.from?.toISOString()).toBe('2026-11-30T21:00:00.000Z');
    expect(thisMonth.to.toISOString()).toBe('2026-11-30T21:30:00.000Z');
    expect(thisMonth.from!.getTime()).toBeLessThanOrEqual(thisMonth.to.getTime());
    expect(thisMonth.prevFrom?.toISOString()).toBe('2026-10-31T21:00:00.000Z');
    expect(thisMonth.prevTo?.toISOString()).toBe('2026-11-30T21:00:00.000Z');
    expect(thisMonth.days).toBe(1);

    // Переход года в январе: 2026-01-01 00:30 Минск -> prevFrom = 2025-12-01 00:00 Минск.
    const minskJanStart = new Date('2025-12-31T21:30:00.000Z');
    const janMonth = resolvePeriodBounds('this_month', minskJanStart);
    expect(janMonth.from?.toISOString()).toBe('2025-12-31T21:00:00.000Z');
    expect(janMonth.prevFrom?.toISOString()).toBe('2025-11-30T21:00:00.000Z');

    const prevMonth = resolvePeriodBounds('prev_month', now);
    expect(prevMonth.from?.toISOString()).toBe('2026-10-31T21:00:00.000Z');
    expect(prevMonth.to.toISOString()).toBe('2026-11-30T20:59:59.999Z');
    expect(prevMonth.prevFrom?.toISOString()).toBe('2026-09-30T21:00:00.000Z');
    expect(prevMonth.prevTo?.toISOString()).toBe('2026-10-31T21:00:00.000Z');
    expect(prevMonth.days).toBe(30);

    const thisYear = resolvePeriodBounds('this_year', now);
    expect(thisYear.from?.toISOString()).toBe('2025-12-31T21:00:00.000Z');
    expect(thisYear.to.toISOString()).toBe('2026-12-31T20:59:59.999Z');
    expect(thisYear.prevFrom?.toISOString()).toBe('2024-12-31T21:00:00.000Z');
    expect(thisYear.days).toBe(365);

    const prevYear = resolvePeriodBounds('prev_year', now);
    expect(prevYear.from?.toISOString()).toBe('2024-12-31T21:00:00.000Z');
    expect(prevYear.to.toISOString()).toBe('2025-12-31T20:59:59.999Z');
    expect(prevYear.prevFrom?.toISOString()).toBe('2023-12-31T21:00:00.000Z');
    expect(prevYear.days).toBe(365);
  });

  it('resolvePeriodBounds обрабатывает custom с валидным диапазоном и фолбэк при некорректном', () => {
    const custom = resolvePeriodBounds('custom', now, { from: '2026-11-01', to: '2026-11-10' });
    expect(custom.from?.toISOString()).toBe('2026-10-31T21:00:00.000Z');
    expect(custom.to.toISOString()).toBe('2026-11-10T20:59:59.999Z');
    expect(custom.days).toBe(10);
    expect(custom.prevTo?.toISOString()).toBe('2026-10-31T21:00:00.000Z');
    expect(custom.prevFrom?.toISOString()).toBe('2026-10-21T21:00:00.000Z');

    // Один день (from === to)
    const oneDay = resolvePeriodBounds('custom', now, { from: '2026-11-05', to: '2026-11-05' });
    expect(oneDay.days).toBe(1);

    // Обратный диапазон или отсутствие customRange падает в дефолт 30d
    const invalid = resolvePeriodBounds('custom', now, { from: '2026-11-10', to: '2026-11-01' });
    expect(invalid.days).toBe(30);
    expect(resolvePeriodBounds('custom', now).days).toBe(30);
  });

  it('resolveWeekBounds формирует 7-дневное окно от начала недели в поясе компании без сравнения', () => {
    const week = resolveWeekBounds('2026-11-30');
    expect(week.from?.toISOString()).toBe('2026-11-29T21:00:00.000Z');
    expect(week.to.toISOString()).toBe('2026-12-06T20:59:59.999Z');
    expect(week.prevFrom).toBeNull();
    expect(week.prevTo).toBeNull();
    expect(week.days).toBe(7);
  });

  it('computeDeltaPercent корректно обрабатывает рост, спад, нули, округление и null', () => {
    expect(computeDeltaPercent(12, null)).toBeNull();
    expect(computeDeltaPercent(0, 0)).toBe(0);
    expect(computeDeltaPercent(5, 0)).toBe(100);
    expect(computeDeltaPercent(15, 10)).toBe(50);
    expect(computeDeltaPercent(5, 10)).toBe(-50);
    expect(computeDeltaPercent(4, 3)).toBe(33.3);
  });

  it('weekBucketStart выравнивает понедельник/среду/воскресенье по поясу компании (Минск)', () => {
    expect(weekBucketStart(new Date('2026-11-30T00:00:00.000Z'))).toEqual({
      key: '2026-11-30',
      label: '30.11',
    });
    expect(weekBucketStart(new Date('2026-12-02T15:00:00.000Z'))).toEqual({
      key: '2026-11-30',
      label: '30.11',
    });
    // Воскресенье 23:59:59 Минск (= 20:59:59 UTC) остаётся в старой неделе.
    expect(weekBucketStart(new Date('2026-12-06T20:59:59.000Z'))).toEqual({
      key: '2026-11-30',
      label: '30.11',
    });
    // Понедельник 00:30 Минск (= воскресенье 21:30 UTC) уходит в новую неделю.
    expect(weekBucketStart(new Date('2026-12-06T21:30:00.000Z'))).toEqual({
      key: '2026-12-07',
      label: '07.12',
    });
    expect(weekBucketStart(new Date('2026-01-01T10:00:00.000Z'))).toEqual({
      key: '2025-12-29',
      label: '29.12',
    });

    expect(companyTodayIso(new Date('2026-12-02T20:59:59.000Z'))).toBe('2026-12-02');
    expect(companyTodayIso(new Date('2026-12-02T22:30:00.000Z'))).toBe('2026-12-03');
  });

  it('resolvePeriodBounds считает today, yesterday, this_week, prev_week и toCompanyDateBounds не сдвигает сутки в UTC+3 (#1843)', () => {
    // 2026-12-24 12:00 UTC = 15:00 Минск (четверг; неделя 21.12..27.12).
    const thu = new Date('2026-12-24T12:00:00.000Z');

    const today = resolvePeriodBounds('today', thu);
    expect(today.days).toBe(1);
    expect(today.from?.toISOString()).toBe('2026-12-23T21:00:00.000Z');
    expect(today.to.toISOString()).toBe('2026-12-24T20:59:59.999Z');
    expect(today.prevFrom?.toISOString()).toBe('2026-12-22T21:00:00.000Z');
    expect(today.prevTo?.toISOString()).toBe('2026-12-23T21:00:00.000Z');

    // Для @db.Date колонки «Сегодня» даёт строго 2026-12-24..2026-12-24 (без захвата 23.12!).
    const todayDateOnly = toCompanyDateBounds(today.from, today.to);
    expect(todayDateOnly.fromIso).toBe('2026-12-24');
    expect(todayDateOnly.toIso).toBe('2026-12-24');
    expect(todayDateOnly.from?.toISOString()).toBe('2026-12-24T00:00:00.000Z');
    expect(todayDateOnly.to.toISOString()).toBe('2026-12-24T00:00:00.000Z');

    const prevDateOnly = toCompanyDateBounds(today.prevFrom, today.prevTo!, { exclusiveEnd: true });
    expect(prevDateOnly.fromIso).toBe('2026-12-23');
    expect(prevDateOnly.toIso).toBe('2026-12-23');

    const yesterday = resolvePeriodBounds('yesterday', thu);
    expect(yesterday.days).toBe(1);
    expect(toCompanyDateBounds(yesterday.from, yesterday.to)).toMatchObject({
      fromIso: '2026-12-23',
      toIso: '2026-12-23',
    });

    const thisWeek = resolvePeriodBounds('this_week', thu);
    expect(thisWeek.days).toBe(7);
    expect(toCompanyDateBounds(thisWeek.from, thisWeek.to)).toMatchObject({
      fromIso: '2026-12-21',
      toIso: '2026-12-27',
    });

    const prevWeek = resolvePeriodBounds('prev_week', thu);
    expect(prevWeek.days).toBe(7);
    expect(toCompanyDateBounds(prevWeek.from, prevWeek.to)).toMatchObject({
      fromIso: '2026-12-14',
      toIso: '2026-12-20',
    });
  });
});
