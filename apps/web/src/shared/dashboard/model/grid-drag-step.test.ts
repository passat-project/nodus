import { describe, expect, it } from 'vitest';

import {
  computeDragLayoutFromOrigin,
  moveItemWithSwap,
  snapCellWithHysteresis,
} from './grid-drag-step.js';
import {
  compactVertical,
  layoutsEqual,
  rectsOverlap,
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

/** Симулирует кадр `pointermove` от замороженного `originLayout` (как `useGridPointerInteraction`). */
function simulateDragFrame(
  state: { originLayout: GridRect[]; layout: GridRect[]; cellX: number; cellY: number },
  activeId: string,
  rawTargetX: number,
  rawTargetY: number,
  cols = 12,
): {
  originLayout: GridRect[];
  layout: GridRect[];
  cellX: number;
  cellY: number;
  changed: boolean;
} {
  const origin = state.originLayout.find((item) => item.i === activeId)!;
  const maxX = Math.max(0, cols - origin.w);
  const originMaxBottom = state.originLayout.reduce(
    (max, item) => (item.i === activeId ? max : Math.max(max, item.y + item.h)),
    0,
  );
  const nextCellX = snapCellWithHysteresis(rawTargetX, state.cellX, 0, maxX);
  const nextCellY = snapCellWithHysteresis(rawTargetY, state.cellY, 0, originMaxBottom);
  if (nextCellX === state.cellX && nextCellY === state.cellY) {
    return { ...state, changed: false };
  }
  const nextLayout = computeDragLayoutFromOrigin(
    state.originLayout,
    activeId,
    nextCellX,
    nextCellY,
    cols,
  );
  return {
    originLayout: state.originLayout,
    layout: nextLayout,
    cellX: nextCellX,
    cellY: nextCellY,
    changed: !layoutsEqual(nextLayout, state.layout),
  };
}

describe('grid-drag-step (computeDragLayoutFromOrigin)', () => {
  const fourKpiRow: GridRect[] = [
    { i: 'a', x: 0, y: 0, w: 3, h: 3 },
    { i: 'b', x: 3, y: 0, w: 3, h: 3 },
    { i: 'c', x: 6, y: 0, w: 3, h: 3 },
    { i: 'd', x: 9, y: 0, w: 3, h: 3 },
  ];

  const fullHomeGrid: GridRect[] = [
    { i: 'kpi-1', x: 0, y: 0, w: 3, h: 3 },
    { i: 'kpi-2', x: 3, y: 0, w: 3, h: 3 },
    { i: 'kpi-3', x: 6, y: 0, w: 3, h: 3 },
    { i: 'inbox', x: 9, y: 0, w: 3, h: 3 },
    { i: 'labor', x: 0, y: 3, w: 8, h: 7 },
    { i: 'statuses', x: 8, y: 3, w: 4, h: 7 },
    { i: 'news', x: 0, y: 10, w: 6, h: 7 },
    { i: 'overtime', x: 6, y: 10, w: 6, h: 7 },
    { i: 'birthdays', x: 0, y: 17, w: 6, h: 6 },
    { i: 'absences', x: 6, y: 17, w: 6, h: 6 },
  ];

  it('перетаскивание 1→2→3→4→3→2→1 с шагом 0.05: ровно 6 сдвигов, по 1 соседу, без откатов', () => {
    let state = { originLayout: fourKpiRow, layout: fourKpiRow, cellX: 0, cellY: 0 };
    const transitions: string[][] = [rowOrder(state.layout)];

    for (let x = 0; x <= 9.05; x += 0.05) {
      const prev = state.layout;
      const next = simulateDragFrame(state, 'a', x, 0);
      state = {
        originLayout: next.originLayout,
        layout: next.layout,
        cellX: next.cellX,
        cellY: next.cellY,
      };
      if (next.changed) {
        expect(countMovedNeighbors(prev, state.layout, 'a')).toBe(1);
        transitions.push(rowOrder(state.layout));
      }
      if (x >= 2.2) expect(state.layout.find((item) => item.i === 'b')?.x).toBe(0);
    }

    for (let x = 9; x >= -0.05; x -= 0.05) {
      const prev = state.layout;
      const next = simulateDragFrame(state, 'a', x, 0);
      state = {
        originLayout: next.originLayout,
        layout: next.layout,
        cellX: next.cellX,
        cellY: next.cellY,
      };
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

  it('обратимость: проход «Входящие письма» до самого низа и обратно не разбуривает дашборд и не вибрирует', () => {
    let state = { originLayout: fullHomeGrid, layout: fullHomeGrid, cellX: 9, cellY: 0 };
    let changesDown = 0;

    for (let i = 0; i <= 1150; i += 1) {
      const y = i * 0.02 + (i % 2 === 0 ? 0.04 : -0.04);
      const x = y > 16 ? 3 : 9;
      const next = simulateDragFrame(state, 'inbox', x, Math.max(0, y));
      state = {
        originLayout: next.originLayout,
        layout: next.layout,
        cellX: next.cellX,
        cellY: next.cellY,
      };
      if (next.changed) changesDown += 1;
      for (let m = 0; m < state.layout.length; m += 1) {
        for (let n = m + 1; n < state.layout.length; n += 1) {
          expect(rectsOverlap(state.layout[m]!, state.layout[n]!)).toBe(false);
        }
      }
    }

    expect(changesDown).toBeLessThanOrEqual(25);
    expect(state.layout.find((item) => item.i === 'statuses')).toMatchObject({ x: 8, y: 3 });
    expect(state.layout.find((item) => item.i === 'overtime')).toMatchObject({ x: 6, y: 10 });
    expect(state.layout.find((item) => item.i === 'birthdays')).toMatchObject({ x: 0, y: 17 });
    expect(state.layout.find((item) => item.i === 'absences')).toMatchObject({ x: 6, y: 17 });
    expect(state.layout.find((item) => item.i === 'inbox')).toMatchObject({ x: 3, y: 23 });

    for (let y = 23; y >= 0; y -= 0.25) {
      const next = simulateDragFrame(state, 'inbox', 9, y);
      state = {
        originLayout: next.originLayout,
        layout: next.layout,
        cellX: next.cellX,
        cellY: next.cellY,
      };
    }
    expect(layoutsEqual(state.layout, fullHomeGrid)).toBe(true);
  });

  it('коридор под «Задачи по статусам»: скользит по x=6..9 при отклонении Y и не телепортируется наверх', () => {
    const dropped = compactVertical(computeDragLayoutFromOrigin(fullHomeGrid, 'inbox', 8, 10, 12));
    expect(dropped.find((item) => item.i === 'inbox')).toMatchObject({ x: 8, y: 10 });

    let state = { originLayout: dropped, layout: dropped, cellX: 8, cellY: 10 };
    for (const [tx, ty] of [
      [7, 10.75],
      [6, 10.75],
      [7, 9.25],
      [8, 9.25],
      [9, 9.25],
    ] as const) {
      const next = simulateDragFrame(state, 'inbox', tx, ty);
      state = {
        originLayout: next.originLayout,
        layout: next.layout,
        cellX: next.cellX,
        cellY: next.cellY,
      };
      expect(state.layout.find((item) => item.i === 'inbox')).toMatchObject({ x: tx, y: 10 });
    }

    const committed = compactVertical(state.layout);
    expect(committed.find((item) => item.i === 'inbox')).toMatchObject({ x: 9, y: 10 });
    expect(committed.find((item) => item.i === 'statuses')).toMatchObject({ x: 8, y: 3 });
  });

  it('разноширинные блоки (8 и 4) и (4, 3, 5) не осциллируют и не теряют ширину', () => {
    const row: GridRect[] = [
      { i: 'wide', x: 0, y: 0, w: 8, h: 7 },
      { i: 'narrow', x: 8, y: 0, w: 4, h: 7 },
    ];
    let state = { originLayout: row, layout: row, cellX: 8, cellY: 0 };
    const narrowMoves: string[][] = [rowOrder(state.layout)];
    for (let x = 8; x >= 0; x -= 0.1) {
      const next = simulateDragFrame(state, 'narrow', x, 0);
      state = {
        originLayout: next.originLayout,
        layout: next.layout,
        cellX: next.cellX,
        cellY: next.cellY,
      };
      if (next.changed) narrowMoves.push(rowOrder(state.layout));
    }
    for (let x = 0; x <= 8; x += 0.1) {
      const next = simulateDragFrame(state, 'narrow', x, 0);
      state = {
        originLayout: next.originLayout,
        layout: next.layout,
        cellX: next.cellX,
        cellY: next.cellY,
      };
      if (next.changed) narrowMoves.push(rowOrder(state.layout));
    }
    expect(narrowMoves).toEqual([
      ['wide', 'narrow'],
      ['narrow', 'wide'],
      ['wide', 'narrow'],
    ]);

    const trio: GridRect[] = [
      { i: 'a', x: 0, y: 0, w: 4, h: 4 },
      { i: 'b', x: 4, y: 0, w: 3, h: 4 },
      { i: 'c', x: 7, y: 0, w: 5, h: 4 },
    ];
    const moved = moveItemWithSwap(trio, 'a', trio[0]!, 8, 0, 12);
    expect(moved.find((item) => item.i === 'b')).toMatchObject({ x: 0, y: 0, w: 3 });
    expect(moved.find((item) => item.i === 'c')).toMatchObject({ x: 3, y: 0, w: 5 });
    expect(moved.find((item) => item.i === 'a')).toMatchObject({ x: 8, y: 0, w: 4 });
  });

  it('прямой SWAP равных карточек между рядами, push без наложений и защита нижнего ряда', () => {
    expect(
      computeDragLayoutFromOrigin(fullHomeGrid, 'kpi-1', 0, 1, 12).find((i) => i.i === 'labor')?.y,
    ).toBe(3);
    expect(moveItemWithSwap(fourKpiRow, 'missing', fourKpiRow[0]!, 4, 0)).toEqual(fourKpiRow);

    const grid: GridRect[] = [
      { i: 'top-left', x: 0, y: 0, w: 6, h: 6 },
      { i: 'top-right', x: 6, y: 0, w: 6, h: 6 },
      { i: 'bottom-left', x: 0, y: 6, w: 6, h: 6 },
      { i: 'bottom-right', x: 6, y: 6, w: 6, h: 6 },
    ];
    const swapped = moveItemWithSwap(grid, 'top-left', grid[0]!, 6, 6);
    expect(swapped.find((item) => item.i === 'top-left')).toMatchObject({ x: 6, y: 6 });
    expect(swapped.find((item) => item.i === 'bottom-right')).toMatchObject({ x: 0, y: 0 });

    const stacked: GridRect[] = [
      { i: 'full', x: 0, y: 0, w: 12, h: 4 },
      { i: 'left', x: 0, y: 4, w: 6, h: 6 },
      { i: 'right', x: 6, y: 4, w: 6, h: 6 },
    ];
    const pushed = moveItemWithSwap(stacked, 'full', stacked[0]!, 0, 4);
    for (let i = 0; i < pushed.length; i += 1) {
      for (let j = i + 1; j < pushed.length; j += 1) {
        expect(rectsOverlap(pushed[i]!, pushed[j]!)).toBe(false);
      }
    }
  });
});
