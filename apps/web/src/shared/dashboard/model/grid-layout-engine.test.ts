import { describe, expect, it } from 'vitest';

import {
  compactVertical,
  computeGridRows,
  getWidgetMinSize,
  rectsOverlap,
  resizeItem,
  type GridRect,
} from './grid-layout-engine.js';

describe('grid-layout-engine', () => {
  it('ресайз ограничивает размеры в 2..12 и раздвигает соседей без наложений', () => {
    const grid: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 6, h: 4 },
      { i: 'b', x: 6, y: 0, w: 6, h: 4 },
    ];
    expect(resizeItem(grid, 'missing', 6, 4)).toEqual(grid);
    expect(resizeItem(grid, 'a', 6, 4)).toEqual(grid);

    const resized = resizeItem(grid, 'a', 9, 6);
    expect(resized.find((item) => item.i === 'a')).toMatchObject({ x: 0, y: 0, w: 9, h: 6 });
    expect(resized.find((item) => item.i === 'b')).toMatchObject({ x: 6, y: 6, w: 6, h: 4 });
  });

  it('compactVertical физически прижимает вверх без телепортации сквозь стоящие выше блоки', () => {
    const gapped: GridRect[] = [
      { i: 'a', x: 0, y: 5, w: 6, h: 3 },
      { i: 'b', x: 6, y: 10, w: 6, h: 4 },
    ];
    const compacted = compactVertical(gapped);
    expect(compacted.find((item) => item.i === 'a')?.y).toBe(0);
    expect(compacted.find((item) => item.i === 'b')?.y).toBe(0);
    expect(computeGridRows(compacted)).toBe(4);

    // Карточка под стеной (y=10) не перепрыгивает в верхнюю дырку (y=0) сквозь блок (y=3..10).
    const walled: GridRect[] = [
      { i: 'left-top', x: 0, y: 0, w: 8, h: 3 },
      { i: 'wall', x: 8, y: 3, w: 4, h: 7 },
      { i: 'under-wall', x: 9, y: 10, w: 3, h: 3 },
    ];
    const kept = compactVertical(walled);
    expect(kept.find((item) => item.i === 'under-wall')).toMatchObject({ x: 9, y: 7 });
    expect(rectsOverlap(kept[1]!, kept[2]!)).toBe(false);
  });

  it('getWidgetMinSize и resizeItem ограничивают минимальную высоту графиков (minH=4) и KPI (minH=2)', () => {
    expect(getWidgetMinSize('kpi')).toEqual({ minW: 2, minH: 2 });
    expect(getWidgetMinSize('banner')).toEqual({ minW: 3, minH: 2 });
    expect(getWidgetMinSize('chart')).toEqual({ minW: 3, minH: 4 });
    expect(getWidgetMinSize('news_feed')).toEqual({ minW: 3, minH: 4 });

    const chartGrid: GridRect[] = [{ i: 'c1', x: 0, y: 0, w: 6, h: 6 }];
    const { minW, minH } = getWidgetMinSize('chart');
    const resized = resizeItem(chartGrid, 'c1', 1, 2, 12, minW, minH);
    expect(resized[0]).toMatchObject({ w: 3, h: 4 });
  });
});
