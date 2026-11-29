import { describe, expect, it } from 'vitest';

import {
  BAR_HEIGHT,
  HEADER_DAY_HEIGHT,
  HEADER_HEIGHT,
  HEADER_MONTH_HEIGHT,
  LANE_HEIGHT,
  ROW_PADDING,
  barTop,
  rowHeight,
} from './timeline-geometry.js';

describe('геометрия графика (#1097)', () => {
  it('строка = дорожки + поля; хотя бы одна дорожка', () => {
    expect(rowHeight(1)).toBe(LANE_HEIGHT + ROW_PADDING * 2);
    expect(rowHeight(3)).toBe(LANE_HEIGHT * 3 + ROW_PADDING * 2);
    // Пересечений нет — строка всё равно держит одну дорожку.
    expect(rowHeight(0)).toBe(LANE_HEIGHT + ROW_PADDING * 2);
  });

  it('полоса центрируется в дорожке и не вылезает за неё', () => {
    expect(barTop(0)).toBe(ROW_PADDING + (LANE_HEIGHT - BAR_HEIGHT) / 2);
    expect(barTop(2) - barTop(0)).toBe(LANE_HEIGHT * 2);
    expect(BAR_HEIGHT).toBeLessThan(LANE_HEIGHT);
  });

  it('шапка постоянной высоты: строки дней и месяцев складываются', () => {
    expect(HEADER_MONTH_HEIGHT + HEADER_DAY_HEIGHT).toBe(HEADER_HEIGHT);
  });
});
