import { describe, expect, it } from 'vitest';

import {
  compactVertical,
  computeGridRows,
  getWidgetMinSize,
  moveItemWithSwap,
  rectsOverlap,
  resizeItem,
  type GridRect,
} from './grid-layout-engine.js';

describe('grid-layout-engine', () => {
  const fourKpiRow: GridRect[] = [
    { i: 'a', x: 0, y: 0, w: 3, h: 3 },
    { i: 'b', x: 3, y: 0, w: 3, h: 3 },
    { i: 'c', x: 6, y: 0, w: 3, h: 3 },
    { i: 'd', x: 9, y: 0, w: 3, h: 3 },
  ];

  it('плавно сдвигает ряд из 4 KPI по порядку при перетаскивании без вермишели ([a,b,c,d] → [b,c,a,d] → [b,c,d,a])', () => {
    // Тянем первую (a) на вторую (b): [b, a, c, d].
    const step1 = moveItemWithSwap(fourKpiRow, 'a', fourKpiRow[0]!, 3, 0, 12, 4.5, 1);
    expect(step1.map((item) => [item.i, item.x])).toEqual([
      ['a', 3],
      ['b', 0],
      ['c', 6],
      ['d', 9],
    ]);

    // Тянем дальше на третью (c): [b, c, a, d] — b остаётся первым, c сдвигается на второе!
    const step2 = moveItemWithSwap(fourKpiRow, 'a', fourKpiRow[0]!, 6, 0, 12, 7.5, 1);
    expect(step2.map((item) => [item.i, item.x])).toEqual([
      ['a', 6],
      ['b', 0],
      ['c', 3],
      ['d', 9],
    ]);

    // Тянем дальше на четвёртую (d): [b, c, d, a].
    const step3 = moveItemWithSwap(fourKpiRow, 'a', fourKpiRow[0]!, 9, 0, 12, 10.5, 1);
    expect(step3.every((item) => item.y === 0)).toBe(true);
    expect(step3.map((item) => [item.i, item.x])).toEqual([
      ['a', 9],
      ['b', 0],
      ['c', 3],
      ['d', 6],
    ]);
  });

  it('выполняет прямой SWAP двух карточек разного ряда одинакового размера', () => {
    const grid: GridRect[] = [
      { i: 'top-left', x: 0, y: 0, w: 6, h: 6 },
      { i: 'top-right', x: 6, y: 0, w: 6, h: 6 },
      { i: 'bottom-left', x: 0, y: 6, w: 6, h: 6 },
      { i: 'bottom-right', x: 6, y: 6, w: 6, h: 6 },
    ];
    const next = moveItemWithSwap(grid, 'top-left', grid[0]!, 6, 6);
    expect(next.find((item) => item.i === 'top-left')).toMatchObject({ x: 6, y: 6 });
    expect(next.find((item) => item.i === 'bottom-right')).toMatchObject({ x: 0, y: 0 });
    expect(next.find((item) => item.i === 'top-right')).toMatchObject({ x: 6, y: 0 });
    expect(next.find((item) => item.i === 'bottom-left')).toMatchObject({ x: 0, y: 6 });
  });

  it('переставляет два блока разной ширины (8 и 4) симметрично в обе стороны по курсору', () => {
    const row: GridRect[] = [
      { i: 'wide', x: 0, y: 0, w: 8, h: 7 },
      { i: 'narrow', x: 8, y: 0, w: 4, h: 7 },
    ];
    // Тянем узкую (4) влево на широкую (8): курсор на x=6.5 — мгновенный swap!
    const movedLeft = moveItemWithSwap(row, 'narrow', row[1]!, 4, 0, 12, 6.5, 2);
    expect(movedLeft.find((item) => item.i === 'narrow')).toMatchObject({ x: 0, y: 0, w: 4 });
    expect(movedLeft.find((item) => item.i === 'wide')).toMatchObject({ x: 4, y: 0, w: 8 });

    // Тянем широкую (8) вправо на узкую (4): курсор на x=9.2 — мгновенный swap!
    const movedRight = moveItemWithSwap(row, 'wide', row[0]!, 2, 0, 12, 9.2, 2);
    expect(movedRight.find((item) => item.i === 'narrow')).toMatchObject({ x: 0, y: 0, w: 4 });
    expect(movedRight.find((item) => item.i === 'wide')).toMatchObject({ x: 4, y: 0, w: 8 });

    // Внутри dead-zone (курсор чуть задел край на 8.2 < 8.8) — раскладка не дёргается.
    const deadZone = moveItemWithSwap(row, 'wide', row[0]!, 1, 0, 12, 8.2, 2);
    expect(deadZone.find((item) => item.i === 'wide')).toMatchObject({ x: 0, y: 0, w: 8 });
  });

  it('мягко сдвигает соседей вниз, если прямой swap невозможен, без пересечений', () => {
    const grid: GridRect[] = [
      { i: 'full', x: 0, y: 0, w: 12, h: 4 },
      { i: 'left', x: 0, y: 4, w: 6, h: 6 },
      { i: 'right', x: 6, y: 4, w: 6, h: 6 },
    ];
    const next = moveItemWithSwap(grid, 'full', grid[0]!, 0, 4);
    // Убеждаемся, что после операции нет ни одного пересечения.
    for (let i = 0; i < next.length; i += 1) {
      for (let j = i + 1; j < next.length; j += 1) {
        expect(rectsOverlap(next[i]!, next[j]!)).toBe(false);
      }
    }
  });

  it('ресайз ограничивает размеры в 2..12 и раздвигает соседей без наложений', () => {
    const grid: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 6, h: 4 },
      { i: 'b', x: 6, y: 0, w: 6, h: 4 },
    ];
    const next = resizeItem(grid, 'a', 9, 6);
    expect(next.find((item) => item.i === 'a')).toMatchObject({ x: 0, y: 0, w: 9, h: 6 });
    expect(next.find((item) => item.i === 'b')).toMatchObject({ x: 6, y: 6, w: 6, h: 4 });
  });

  it('compactVertical закрывает пустые дыры и вычисляет общую высоту', () => {
    const gapped: GridRect[] = [
      { i: 'a', x: 0, y: 5, w: 6, h: 3 },
      { i: 'b', x: 6, y: 10, w: 6, h: 4 },
    ];
    const compacted = compactVertical(gapped);
    expect(compacted.find((item) => item.i === 'a')?.y).toBe(0);
    expect(compacted.find((item) => item.i === 'b')?.y).toBe(0);
    expect(computeGridRows(compacted)).toBe(4);
  });

  it('плавно сдвигает 3 блока разной ширины [4, 3, 5] в одном ряду без потери ширины', () => {
    const row: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 4, h: 4 },
      { i: 'b', x: 4, y: 0, w: 3, h: 4 },
      { i: 'c', x: 7, y: 0, w: 5, h: 4 },
    ];
    // Тянем левый блок (a, w=4) на правый (c, w=5): порядок ряда становится [b, c, a].
    const moved = moveItemWithSwap(row, 'a', row[0]!, 8, 0, 12, 9.5, 2);
    expect(moved.find((item) => item.i === 'b')).toMatchObject({ x: 0, y: 0, w: 3 });
    expect(moved.find((item) => item.i === 'c')).toMatchObject({ x: 3, y: 0, w: 5 });
    expect(moved.find((item) => item.i === 'a')).toMatchObject({ x: 8, y: 0, w: 4 });
  });

  it('обрабатывает возврат в origin, перенос в свободное место, overlapArea-fallback и неизвестный id', () => {
    const sparse: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 4, h: 4 },
      { i: 'b', x: 4, y: 4, w: 4, h: 4 },
    ];
    // Неизвестный id — возврат без изменений.
    expect(moveItemWithSwap(sparse, 'missing', sparse[0]!, 4, 0)).toEqual(sparse);
    expect(resizeItem(sparse, 'missing', 6, 4)).toEqual(sparse);
    // Ресайз на те же габариты — no-op.
    expect(resizeItem(sparse, 'a', 4, 4)).toEqual(sparse);

    // Курсор остался внутри исходного слота origin — раскладка не меняется.
    expect(moveItemWithSwap(sparse, 'a', sparse[0]!, 0.4, 0.4, 12, 1.5, 1.5)).toEqual(sparse);

    // Перенос в полностью свободное пространство справа (x=8, y=0) без коллизий.
    const movedFree = moveItemWithSwap(sparse, 'a', sparse[0]!, 8, 0, 12, 10, 1);
    expect(movedFree.find((item) => item.i === 'a')).toMatchObject({ x: 8, y: 0 });

    // Курсор вне всех виджетов, но тело proposed (x=3, y=4, w=4) перекрывает 'b' — срабатывает fallback-swap.
    const fallbackSwap = moveItemWithSwap(sparse, 'a', sparse[0]!, 3, 4, 12, 2.5, 5);
    expect(fallbackSwap.find((item) => item.i === 'a')).toMatchObject({ x: 4, y: 4 });
    expect(fallbackSwap.find((item) => item.i === 'b')).toMatchObject({ x: 0, y: 0 });

    // Перекрытие с двумя узкими виджетами сразу, когда прямой swap невозможен — мягкий push вниз.
    const wideAndTwo: GridRect[] = [
      { i: 'wide', x: 0, y: 0, w: 8, h: 4 },
      { i: 'b1', x: 0, y: 4, w: 4, h: 4 },
      { i: 'b2', x: 4, y: 4, w: 4, h: 4 },
    ];
    const pushed = moveItemWithSwap(wideAndTwo, 'wide', wideAndTwo[0]!, 0, 4, 12, 10, 5);
    for (let i = 0; i < pushed.length; i += 1) {
      for (let j = i + 1; j < pushed.length; j += 1) {
        expect(rectsOverlap(pushed[i]!, pushed[j]!)).toBe(false);
      }
    }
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
