import { describe, expect, it } from 'vitest';

import { moveItemWithSwap, placeDraggedItem, snapCellWithHysteresis } from './grid-drag-step.js';
import {
  compactVertical,
  computeGridRows,
  getWidgetMinSize,
  layoutsEqual,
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

/** Симулирует один кадр `pointermove` точно так же, как `useGridPointerInteraction`. */
function simulateDragFrame(
  state: { layout: GridRect[]; cellX: number; cellY: number },
  activeId: string,
  rawTargetX: number,
  rawTargetY: number,
  cols = 12,
): { layout: GridRect[]; cellX: number; cellY: number; changed: boolean } {
  const active = state.layout.find((item) => item.i === activeId)!;
  const maxX = Math.max(0, cols - active.w);
  const maxBottom = state.layout.reduce(
    (max, item) => (item.i === activeId ? max : Math.max(max, item.y + item.h)),
    0,
  );
  const nextCellX = snapCellWithHysteresis(rawTargetX, state.cellX, 0, maxX);
  const nextCellY = snapCellWithHysteresis(rawTargetY, state.cellY, 0, maxBottom);
  if (nextCellX === state.cellX && nextCellY === state.cellY) {
    return { ...state, changed: false };
  }
  const nextLayout = placeDraggedItem(
    state.layout,
    activeId,
    nextCellX,
    nextCellY,
    Math.sign(nextCellX - state.cellX),
    Math.sign(nextCellY - state.cellY),
    cols,
  );
  return {
    layout: nextLayout,
    cellX: nextCellX,
    cellY: nextCellY,
    changed: !layoutsEqual(nextLayout, state.layout),
  };
}

describe('grid-layout-engine + placeDraggedItem', () => {
  const fourKpiRow: GridRect[] = [
    { i: 'a', x: 0, y: 0, w: 3, h: 3 },
    { i: 'b', x: 3, y: 0, w: 3, h: 3 },
    { i: 'c', x: 6, y: 0, w: 3, h: 3 },
    { i: 'd', x: 9, y: 0, w: 3, h: 3 },
  ];

  it('непрерывное перетаскивание 1→2→3→4→3→2→1 с шагом 0.05: ровно 6 сдвигов, по 1 соседу, без откатов', () => {
    let state = { layout: fourKpiRow, cellX: 0, cellY: 0 };
    const transitions: string[][] = [rowOrder(state.layout)];

    for (let x = 0; x <= 9.05; x += 0.05) {
      const prev = state.layout;
      const next = simulateDragFrame(state, 'a', x, 0);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      if (next.changed) {
        expect(countMovedNeighbors(prev, state.layout, 'a')).toBe(1);
        transitions.push(rowOrder(state.layout));
      }
      if (x >= 2.2) expect(state.layout.find((item) => item.i === 'b')?.x).toBe(0);
    }

    for (let x = 9; x >= -0.05; x -= 0.05) {
      const prev = state.layout;
      const next = simulateDragFrame(state, 'a', x, 0);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      if (next.changed) {
        expect(countMovedNeighbors(prev, state.layout, 'a')).toBe(1);
        transitions.push(rowOrder(state.layout));
      }
      if (x >= 2.2) expect(state.layout.find((item) => item.i === 'b')?.x).toBe(0);
    }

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

  it('маленькая карточка (3×3) медленно тянется вниз через большую (8×7): 0 вибраций и плавный выход под неё', () => {
    const homeLikeGrid: GridRect[] = [
      ...fourKpiRow,
      { i: 'big', x: 0, y: 3, w: 8, h: 7 },
      { i: 'side', x: 8, y: 3, w: 4, h: 7 },
    ];
    let state = { layout: homeLikeGrid, cellX: 0, cellY: 0 };
    let totalChanges = 0;

    // 550 микрошагов с шагом 0.02 + симуляция мелкого дрожания руки ±0.05 на границе.
    for (let i = 0; i <= 550; i += 1) {
      const y = i * 0.02 + (i % 2 === 0 ? 0.04 : -0.04);
      const next = simulateDragFrame(state, 'a', 0, Math.max(0, y));
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      if (next.changed) totalChanges += 1;
      // Ни на одном кадре не должно быть пересечений.
      for (let m = 0; m < state.layout.length; m += 1) {
        for (let n = m + 1; n < state.layout.length; n += 1) {
          expect(rectsOverlap(state.layout[m]!, state.layout[n]!)).toBe(false);
        }
      }
    }

    // Не 100 вибраций в секунду, а считанные спокойные шаги (< 12 за весь спуск на 11 строк)!
    expect(totalChanges).toBeLessThan(12);
    // В итоге большая карточка `big` вернулась вверх на y=3, а маленькая `a` встала ровно под ней.
    expect(state.layout.find((item) => item.i === 'big')).toMatchObject({ x: 0, y: 3 });
    expect(state.layout.find((item) => item.i === 'a')).toMatchObject({ x: 0, y: 10 });
  });

  it('сценарий скриншотов Главной: «Входящие письма» под «Задачи по статусам» скользит по коридору 6..9 и не улетает вверх при отпускании', () => {
    const homeGrid: GridRect[] = [
      { i: 'kpi-1', x: 0, y: 0, w: 3, h: 3 },
      { i: 'kpi-2', x: 3, y: 0, w: 3, h: 3 },
      { i: 'kpi-3', x: 6, y: 0, w: 3, h: 3 },
      { i: 'inbox', x: 9, y: 0, w: 3, h: 3 },
      { i: 'labor', x: 0, y: 3, w: 8, h: 7 },
      { i: 'statuses', x: 8, y: 3, w: 4, h: 7 },
      { i: 'news', x: 0, y: 10, w: 6, h: 7 },
      { i: 'overtime', x: 6, y: 10, w: 6, h: 7 },
    ];

    // 1. Тянем «Входящие письма» (9,0) вниз до y=10 под «Задачи по статусам».
    let state = { layout: homeGrid, cellX: 9, cellY: 0 };
    for (let y = 0; y <= 10.2; y += 0.25) {
      const next = simulateDragFrame(state, 'inbox', 9, y);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
    }
    expect(state.layout.find((item) => item.i === 'statuses')).toMatchObject({ x: 8, y: 3 });
    expect(state.layout.find((item) => item.i === 'inbox')).toMatchObject({ x: 9, y: 10 });

    // 2. В коридорчике x=6..9, y=10..13 двигаем влево-вправо с отклонением руки на ±0.7 строки (cellY=11 и 9):
    // фантом обязан свободно скользить на каждую колонку 8, 7, 6, 7, 8, 9 без залипания!
    for (const [tx, ty] of [
      [8, 10.75],
      [7, 10.75],
      [6, 10.75],
      [7, 9.25],
      [8, 9.25],
      [9, 9.25],
    ] as const) {
      const next = simulateDragFrame(state, 'inbox', tx, ty);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      expect(state.layout.find((item) => item.i === 'inbox')).toMatchObject({ x: tx, y: 10 });
    }

    // 3. Отпускаем на (9, 10) — финальный compactVertical НЕ телепортирует «Входящие письма» на y=0!
    const committed = compactVertical(state.layout);
    expect(committed.find((item) => item.i === 'inbox')).toMatchObject({ x: 9, y: 10 });
    expect(committed.find((item) => item.i === 'statuses')).toMatchObject({ x: 8, y: 3 });
    expect(committed.find((item) => item.i === 'overtime')).toMatchObject({ x: 6, y: 13 });
  });

  it('разноширинные блоки (8 и 4) при плавном ведении туда-обратно не осциллируют в обе стороны', () => {
    const row: GridRect[] = [
      { i: 'wide', x: 0, y: 0, w: 8, h: 7 },
      { i: 'narrow', x: 8, y: 0, w: 4, h: 7 },
    ];

    let state = { layout: row, cellX: 8, cellY: 0 };
    const narrowTransitions: string[][] = [rowOrder(state.layout)];
    for (let x = 8; x >= 0; x -= 0.1) {
      const next = simulateDragFrame(state, 'narrow', x, 0);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      if (next.changed) narrowTransitions.push(rowOrder(state.layout));
    }
    for (let x = 0; x <= 8; x += 0.1) {
      const next = simulateDragFrame(state, 'narrow', x, 0);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      if (next.changed) narrowTransitions.push(rowOrder(state.layout));
    }
    expect(narrowTransitions).toEqual([
      ['wide', 'narrow'],
      ['narrow', 'wide'],
      ['wide', 'narrow'],
    ]);

    state = { layout: row, cellX: 0, cellY: 0 };
    const wideTransitions: string[][] = [rowOrder(state.layout)];
    for (let x = 0; x <= 4; x += 0.1) {
      const next = simulateDragFrame(state, 'wide', x, 0);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      if (next.changed) wideTransitions.push(rowOrder(state.layout));
    }
    for (let x = 4; x >= 0; x -= 0.1) {
      const next = simulateDragFrame(state, 'wide', x, 0);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      if (next.changed) wideTransitions.push(rowOrder(state.layout));
    }
    expect(wideTransitions).toEqual([
      ['wide', 'narrow'],
      ['narrow', 'wide'],
      ['wide', 'narrow'],
    ]);
  });

  it('в узкой свободной колонке (6 свободных колонок под две карточки w=3) фантом шагает в каждую ячейку без блокировок', () => {
    const corridor: GridRect[] = [
      { i: 'left-tall', x: 0, y: 0, w: 6, h: 10 },
      { i: 'card', x: 6, y: 0, w: 3, h: 3 },
    ];
    let state = { layout: corridor, cellX: 6, cellY: 0 };
    for (const [tx, ty] of [
      [7, 0],
      [8, 0],
      [9, 0],
      [9, 2],
      [9, 4],
      [6, 4],
    ] as const) {
      const next = simulateDragFrame(state, 'card', tx, ty);
      expect(next.changed).toBe(true);
      state = { layout: next.layout, cellX: next.cellX, cellY: next.cellY };
      expect(state.layout.find((item) => item.i === 'card')).toMatchObject({ x: tx, y: ty });
    }
  });

  it('случайное смещение на 1 строку вниз при ведении по верхнему ряду не дёргает нижний ряд', () => {
    const homeLikeGrid: GridRect[] = [
      ...fourKpiRow,
      { i: 'chart-left', x: 0, y: 3, w: 8, h: 7 },
      { i: 'chart-right', x: 8, y: 3, w: 4, h: 7 },
    ];
    const next = placeDraggedItem(homeLikeGrid, 'a', 0, 1, 0, 1, 12);
    expect(next.find((item) => item.i === 'chart-left')).toMatchObject({ x: 0, y: 3 });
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
    const moved = moveItemWithSwap(row, 'a', row[0]!, 8, 0, 12);
    expect(moved.find((item) => item.i === 'b')).toMatchObject({ x: 0, y: 0, w: 3 });
    expect(moved.find((item) => item.i === 'c')).toMatchObject({ x: 3, y: 0, w: 5 });
    expect(moved.find((item) => item.i === 'a')).toMatchObject({ x: 8, y: 0, w: 4 });
  });

  it('ресайз, compactVertical, неизвестный id и минимальные габариты работают корректно', () => {
    const grid: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 6, h: 4 },
      { i: 'b', x: 6, y: 0, w: 6, h: 4 },
    ];
    expect(moveItemWithSwap(grid, 'missing', grid[0]!, 4, 0)).toEqual(grid);
    expect(resizeItem(grid, 'missing', 6, 4)).toEqual(grid);
    expect(resizeItem(grid, 'a', 6, 4)).toEqual(grid);

    const resized = resizeItem(grid, 'a', 9, 6);
    expect(resized.find((item) => item.i === 'a')).toMatchObject({ x: 0, y: 0, w: 9, h: 6 });
    expect(resized.find((item) => item.i === 'b')).toMatchObject({ x: 6, y: 6, w: 6, h: 4 });

    const gapped: GridRect[] = [
      { i: 'a', x: 0, y: 5, w: 6, h: 3 },
      { i: 'b', x: 6, y: 10, w: 6, h: 4 },
    ];
    const compacted = compactVertical(gapped);
    expect(compacted.find((item) => item.i === 'a')?.y).toBe(0);
    expect(compacted.find((item) => item.i === 'b')?.y).toBe(0);
    expect(computeGridRows(compacted)).toBe(4);

    expect(getWidgetMinSize('kpi')).toEqual({ minW: 2, minH: 2 });
    expect(getWidgetMinSize('banner')).toEqual({ minW: 3, minH: 2 });
    expect(getWidgetMinSize('chart')).toEqual({ minW: 3, minH: 4 });
    expect(getWidgetMinSize('news_feed')).toEqual({ minW: 3, minH: 4 });
  });
});
