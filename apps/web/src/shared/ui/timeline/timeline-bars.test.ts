import { describe, expect, it } from 'vitest';

import { assignLanes, clipBar } from './timeline-bars.js';
import { buildTimeline } from './timeline-scale.js';

const december = buildTimeline('month', '2026-12-10');
const TODAY = '2026-12-10';

describe('clipBar (#1097)', () => {
  it('период внутри окна — без отсечения', () => {
    expect(clipBar({ startDate: '2026-12-10', endDate: '2026-12-24' }, december, TODAY)).toEqual({
      startIndex: 9,
      endIndex: 23,
      clippedStart: false,
      clippedEnd: false,
      openEnded: false,
    });
  });

  it('начался раньше и кончается позже окна — оба края отсечены', () => {
    const bar = clipBar({ startDate: '2026-11-20', endDate: '2027-01-10' }, december, TODAY);
    expect(bar).toMatchObject({
      startIndex: 0,
      endIndex: 30,
      clippedStart: true,
      clippedEnd: true,
    });
  });

  it('вне окна — полосы нет', () => {
    expect(clipBar({ startDate: '2026-11-01', endDate: '2026-11-30' }, december, TODAY)).toBeNull();
    expect(clipBar({ startDate: '2027-01-01', endDate: '2027-01-05' }, december, TODAY)).toBeNull();
  });

  it('открытый период тянется до сегодня; сегодня раньше начала — один день', () => {
    expect(clipBar({ startDate: '2026-12-08', endDate: null }, december, TODAY)).toMatchObject({
      startIndex: 7,
      endIndex: 9,
      openEnded: true,
      clippedEnd: false,
    });
    expect(clipBar({ startDate: '2026-12-15', endDate: null }, december, TODAY)).toMatchObject({
      startIndex: 14,
      endIndex: 14,
      openEnded: true,
    });
    // Сегодня уже за окном: болезнь, начатая в декабре, уходит за правый край.
    expect(
      clipBar({ startDate: '2026-12-20', endDate: null }, december, '2027-01-15'),
    ).toMatchObject({ startIndex: 19, endIndex: 30, clippedEnd: true });
  });
});

describe('assignLanes', () => {
  const bar = (startIndex: number, endIndex: number) => ({ startIndex, endIndex });

  it('непересекающиеся полосы — одна дорожка', () => {
    expect(assignLanes([bar(0, 4), bar(5, 9), bar(12, 14)])).toEqual({
      lanes: [0, 0, 0],
      laneCount: 1,
    });
  });

  it('больничный поверх отпуска уходит на вторую дорожку, следующая возвращается на первую', () => {
    expect(assignLanes([bar(0, 13), bar(4, 6), bar(14, 20)])).toEqual({
      lanes: [0, 1, 0],
      laneCount: 2,
    });
  });

  it('порядок входа не важен; пусто — одна дорожка', () => {
    expect(assignLanes([bar(4, 6), bar(0, 13)]).lanes).toEqual([1, 0]);
    expect(assignLanes([])).toEqual({ lanes: [], laneCount: 1 });
  });
});
