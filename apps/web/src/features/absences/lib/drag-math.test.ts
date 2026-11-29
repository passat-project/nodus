import { describe, expect, it } from 'vitest';

import { applyDrag, dayDelta } from './drag-math.js';

const period = { startDate: '2026-12-10', endDate: '2026-12-14' };

describe('dayDelta (#1097)', () => {
  it('округляет до целых дней; нулевая ширина дня — без сдвига', () => {
    expect(dayDelta(47, 20)).toBe(2);
    expect(dayDelta(-31, 20)).toBe(-2);
    expect(dayDelta(9, 20)).toBe(0);
    expect(dayDelta(100, 0)).toBe(0);
  });
});

describe('applyDrag', () => {
  it('перенос сдвигает обе даты, длительность не меняется', () => {
    expect(applyDrag(period, 'move', 3)).toEqual({
      startDate: '2026-12-13',
      endDate: '2026-12-17',
    });
    expect(applyDrag(period, 'move', -10)).toEqual({
      startDate: '2026-11-30',
      endDate: '2026-12-04',
    });
    expect(applyDrag(period, 'move', 0)).toBe(period);
  });

  it('край начала упирается в конец, край конца — в начало', () => {
    expect(applyDrag(period, 'start', 2)).toEqual({
      startDate: '2026-12-12',
      endDate: '2026-12-14',
    });
    expect(applyDrag(period, 'start', 9)).toEqual({
      startDate: '2026-12-14',
      endDate: '2026-12-14',
    });
    expect(applyDrag(period, 'end', 6)).toEqual({ startDate: '2026-12-10', endDate: '2026-12-20' });
    expect(applyDrag(period, 'end', -9)).toEqual({
      startDate: '2026-12-10',
      endDate: '2026-12-10',
    });
  });

  it('открытый период: перенос двигает начало, правый край не тянется', () => {
    const open = { startDate: '2026-12-10', endDate: null };
    expect(applyDrag(open, 'move', 2)).toEqual({ startDate: '2026-12-12', endDate: null });
    expect(applyDrag(open, 'start', -3)).toEqual({ startDate: '2026-12-07', endDate: null });
    expect(applyDrag(open, 'end', 5)).toBe(open);
  });
});
