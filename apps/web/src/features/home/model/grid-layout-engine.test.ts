import { describe, expect, it } from 'vitest';

import {
  compactVertical,
  computeGridRows,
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

  it('меняет местами 1-к-1 две карточки в ряду из 4 KPI, не сдвигая промежуточные', () => {
    // Тянем первую (a) на четвёртую (d): меняются ТОЛЬКО a и d, b и c стоят на месте!
    const next = moveItemWithSwap(fourKpiRow, 'a', fourKpiRow[0]!, 9, 0, 12, 10.5, 1);
    expect(next.every((item) => item.y === 0)).toBe(true);
    expect(next.find((item) => item.i === 'd')?.x).toBe(0);
    expect(next.find((item) => item.i === 'b')?.x).toBe(3);
    expect(next.find((item) => item.i === 'c')?.x).toBe(6);
    expect(next.find((item) => item.i === 'a')?.x).toBe(9);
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
});
