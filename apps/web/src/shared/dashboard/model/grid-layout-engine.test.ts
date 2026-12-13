import { describe, expect, it } from 'vitest';

import { moveItemWithSwap, stepDragLayout, type DragSwapLock } from './grid-drag-step.js';
import {
  compactVertical,
  computeGridRows,
  getWidgetMinSize,
  rectsOverlap,
  resizeItem,
  type GridRect,
} from './grid-layout-engine.js';

/** Возвращает порядок ID карточек в ряду `y` слева направо. */
function rowOrder(layout: readonly GridRect[], y = 0): string[] {
  return layout
    .filter((item) => item.y === y)
    .sort((a, b) => a.x - b.x)
    .map((item) => item.i);
}

/** Считает, сколько посторонних карточек (кроме `activeId`) изменили `(x, y)` между двумя кадрами. */
function countMovedNeighbors(
  prev: readonly GridRect[],
  next: readonly GridRect[],
  activeId: string,
): number {
  const byId = new Map(prev.map((item) => [item.i, item]));
  return next.filter((item) => {
    if (item.i === activeId) return false;
    const before = byId.get(item.i);
    return !before || before.x !== item.x || before.y !== item.y;
  }).length;
}

describe('grid-layout-engine + stepDragLayout', () => {
  const fourKpiRow: GridRect[] = [
    { i: 'a', x: 0, y: 0, w: 3, h: 3 },
    { i: 'b', x: 3, y: 0, w: 3, h: 3 },
    { i: 'c', x: 6, y: 0, w: 3, h: 3 },
    { i: 'd', x: 9, y: 0, w: 3, h: 3 },
  ];

  it('непрерывное перетаскивание 1→2→3→4→3→2→1 по шагам 0.15: ровно 6 сдвигов, по 1 соседу, без откатов', () => {
    let layout: GridRect[] = fourKpiRow;
    let lock: DragSwapLock | null = null;
    const transitions: string[][] = [rowOrder(layout)];

    // Ведём карточку `a` плавно слева направо от 0.5 до 11.5 с шагом 0.15 колонки.
    for (let col = 0.5; col <= 11.5; col += 0.15) {
      const prev = layout;
      const step = stepDragLayout(layout, 'a', col - 1.5, 0, 12, col, 1.5, lock);
      layout = step.layout;
      lock = step.lock;
      if (step.changed) {
        expect(countMovedNeighbors(prev, layout, 'a')).toBe(1);
        transitions.push(rowOrder(layout));
      }
      // После прохода первой границы (col >= 4.2) `b` обязан оставаться на x=0 до обратного пути.
      if (col >= 4.2) {
        expect(layout.find((item) => item.i === 'b')?.x).toBe(0);
      }
    }

    // Ведём обратно справа налево от 11.5 до 0.5 с шагом 0.15 колонки.
    for (let col = 11.5; col >= 0.5; col -= 0.15) {
      const prev = layout;
      const step = stepDragLayout(layout, 'a', col - 1.5, 0, 12, col, 1.5, lock);
      layout = step.layout;
      lock = step.lock;
      if (step.changed) {
        expect(countMovedNeighbors(prev, layout, 'a')).toBe(1);
        transitions.push(rowOrder(layout));
      }
      // Пока ведём обратно между 4→3→2 (col >= 3.2), `b` не должен сдвигаться с x=0.
      if (col >= 3.2) {
        expect(layout.find((item) => item.i === 'b')?.x).toBe(0);
      }
    }

    // Ровно 6 переходов: никаких откатов, скачков и «вермишели»!
    expect(transitions).toEqual([
      ['a', 'b', 'c', 'd'],
      ['b', 'a', 'c', 'd'],
      ['b', 'c', 'a', 'd'],
      ['b', 'c', 'd', 'a'],
      ['b', 'c', 'a', 'd'],
      ['b', 'a', 'c', 'd'],
      ['a', 'b', 'c', 'd'],
    ]);
  });

  it('разноширинные блоки (8 и 4) при плавном ведении туда-обратно не осциллируют (0 ping-pong)', () => {
    const row: GridRect[] = [
      { i: 'wide', x: 0, y: 0, w: 8, h: 7 },
      { i: 'narrow', x: 8, y: 0, w: 4, h: 7 },
    ];
    let layout = row;
    let lock: DragSwapLock | null = null;
    const transitions: string[][] = [rowOrder(layout)];

    // Тянем узкую (4) влево до самого края: ровно 1 перестановка, никакого обратного мигания!
    for (let col = 10.0; col >= 1.0; col -= 0.2) {
      const step = stepDragLayout(layout, 'narrow', col - 2, 0, 12, col, 3, lock);
      layout = step.layout;
      lock = step.lock;
      if (step.changed) transitions.push(rowOrder(layout));
    }
    // Возвращаем узкую обратно вправо: ровно 1 перестановка обратно.
    for (let col = 1.0; col <= 10.5; col += 0.2) {
      const step = stepDragLayout(layout, 'narrow', col - 2, 0, 12, col, 3, lock);
      layout = step.layout;
      lock = step.lock;
      if (step.changed) transitions.push(rowOrder(layout));
    }

    expect(transitions).toEqual([
      ['wide', 'narrow'],
      ['narrow', 'wide'],
      ['wide', 'narrow'],
    ]);
  });

  it('случайное смещение курсора на верхний край нижнего ряда не сдвигает нижний ряд', () => {
    const homeLikeGrid: GridRect[] = [
      ...fourKpiRow,
      { i: 'chart-left', x: 0, y: 3, w: 8, h: 7 },
      { i: 'chart-right', x: 8, y: 3, w: 4, h: 7 },
    ];
    // Курсор слегка задел верхний край chart-left (y=3.5 < 3 + 1.2) — нижний ряд каменный.
    const step = stepDragLayout(homeLikeGrid, 'a', 3, 0.5, 12, 4.5, 3.5, null);
    expect(step.changed).toBe(false);
    expect(step.layout.find((item) => item.i === 'chart-left')).toMatchObject({ x: 0, y: 3 });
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

  it('мягко сдвигает соседей вниз, если прямой swap невозможен, без пересечений', () => {
    const grid: GridRect[] = [
      { i: 'full', x: 0, y: 0, w: 12, h: 4 },
      { i: 'left', x: 0, y: 4, w: 6, h: 6 },
      { i: 'right', x: 6, y: 4, w: 6, h: 6 },
    ];
    const next = moveItemWithSwap(grid, 'full', grid[0]!, 0, 4);
    for (let i = 0; i < next.length; i += 1) {
      for (let j = i + 1; j < next.length; j += 1) {
        expect(rectsOverlap(next[i]!, next[j]!)).toBe(false);
      }
    }
  });

  it('плавно сдвигает 3 блока разной ширины [4, 3, 5] в одном ряду без потери ширины', () => {
    const row: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 4, h: 4 },
      { i: 'b', x: 4, y: 0, w: 3, h: 4 },
      { i: 'c', x: 7, y: 0, w: 5, h: 4 },
    ];
    const moved = moveItemWithSwap(row, 'a', row[0]!, 8, 0, 12, 9.5, 2);
    expect(moved.find((item) => item.i === 'b')).toMatchObject({ x: 0, y: 0, w: 3 });
    expect(moved.find((item) => item.i === 'c')).toMatchObject({ x: 3, y: 0, w: 5 });
    expect(moved.find((item) => item.i === 'a')).toMatchObject({ x: 8, y: 0, w: 4 });
  });

  it('обрабатывает неизвестный id, свободное пространство без бесконечного вытягивания по Y и ресайз', () => {
    const sparse: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 4, h: 4 },
      { i: 'b', x: 4, y: 4, w: 4, h: 4 },
    ];
    expect(moveItemWithSwap(sparse, 'missing', sparse[0]!, 4, 0)).toEqual(sparse);
    expect(resizeItem(sparse, 'missing', 6, 4)).toEqual(sparse);
    expect(resizeItem(sparse, 'a', 4, 4)).toEqual(sparse);

    // Курсор в своём слоте — без изменений.
    expect(stepDragLayout(sparse, 'a', 0.4, 0.4, 12, 1.5, 1.5).changed).toBe(false);

    // Перенос в полностью свободное пространство справа (x=8, y=0).
    const movedFree = stepDragLayout(sparse, 'a', 8, 0, 12, 10, 1);
    expect(movedFree.changed).toBe(true);
    expect(movedFree.layout.find((item) => item.i === 'a')).toMatchObject({ x: 8, y: 0 });

    // Перенос далеко ниже дна сетки (rawTargetY=30) ограничивается дном остальных блоков (y=8).
    const movedBelow = stepDragLayout(sparse, 'a', 0, 30, 12, 2, 30);
    expect(movedBelow.changed).toBe(true);
    expect(movedBelow.layout.find((item) => item.i === 'a')?.y).toBeLessThanOrEqual(8);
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
