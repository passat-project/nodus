import { describe, expect, it } from 'vitest';

import { MAX_COMB_COLUMNS } from './structure-columns.js';
import {
  resolveCombDrop,
  resolveRowDrop,
  type DropColumn,
  type DropRect,
} from './structure-drop.js';

function rect(id: string, left: number, top: number, width = 200, height = 100): DropRect {
  return { id, left, right: left + width, top, bottom: top + height };
}

describe('structure-drop (#1483)', () => {
  it('resolveRowDrop определяет индекс вставки слева, между и справа от карточек', () => {
    const row = [rect('a', 0, 0), rect('b', 220, 0), rect('c', 440, 0)];
    expect(resolveRowDrop(50, row)).toEqual({
      move: { mode: 'row', targetIndex: 0 },
      indicator: { kind: 'row', index: 0 },
    });
    expect(resolveRowDrop(250, row)).toEqual({
      move: { mode: 'row', targetIndex: 1 },
      indicator: { kind: 'row', index: 1 },
    });
    expect(resolveRowDrop(700, row)).toEqual({
      move: { mode: 'row', targetIndex: 3 },
      indicator: { kind: 'row', index: 3 },
    });
    expect(resolveRowDrop(0, [])).toBeNull();
  });

  it('resolveCombDrop выбирает ближайшую колонку и вертикальный слот, а правее последней — новую колонку', () => {
    const columns: DropColumn[] = [
      { columnIndex: 0, items: [rect('a', 0, 0), rect('b', 0, 120)] },
      { columnIndex: 1, items: [rect('c', 260, 0), rect('d', 260, 120)] },
    ];

    expect(resolveCombDrop({ x: 80, y: 20 }, columns, 'c')).toEqual({
      move: { mode: 'comb', targetColumn: 0, targetIndex: 0 },
      indicator: { kind: 'comb', column: 0, index: 0 },
    });
    expect(resolveCombDrop({ x: 300, y: 110 }, columns, 'a')).toEqual({
      move: { mode: 'comb', targetColumn: 1, targetIndex: 1 },
      indicator: { kind: 'comb', column: 1, index: 1 },
    });
    // Правее последней колонки (right = 460 + 16 = 476) — слот новой колонки.
    expect(resolveCombDrop({ x: 520, y: 50 }, columns, 'a')).toEqual({
      move: { mode: 'comb', targetColumn: 2, targetIndex: 0 },
      indicator: { kind: 'new-column' },
    });
  });

  it('resolveCombDrop не открывает новую колонку для единственной карточки последней колонки или при лимите', () => {
    const singleLast: DropColumn[] = [
      { columnIndex: 0, items: [rect('a', 0, 0), rect('b', 0, 120)] },
      { columnIndex: 1, items: [rect('only', 260, 0)] },
    ];
    expect(resolveCombDrop({ x: 600, y: 50 }, singleLast, 'only')?.indicator.kind).toBe('comb');

    const full: DropColumn[] = Array.from({ length: MAX_COMB_COLUMNS }, (_, col) => ({
      columnIndex: col,
      items: [rect(`n-${col}-0`, col * 240, 0), rect(`n-${col}-1`, col * 240, 120)],
    }));
    expect(
      resolveCombDrop({ x: MAX_COMB_COLUMNS * 300, y: 50 }, full, 'n-0-0')?.indicator.kind,
    ).toBe('comb');
  });
});
