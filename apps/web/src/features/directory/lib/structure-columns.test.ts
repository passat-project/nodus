import { describe, expect, it } from 'vitest';
import type { DepartmentNode } from '@nodus/contracts';

import {
  autoColumnCount,
  buildReorderItems,
  buildStructureLinks,
  COMB_MIN_CHILDREN,
  flattenStructureNodes,
  MAX_COMB_COLUMNS,
  resolveChildrenLayout,
} from './structure-columns.js';

function makeNode(id: string, sortOrder = 0, layoutColumn: number | null = null): DepartmentNode {
  return {
    id,
    name: id,
    kind: 'management',
    parentId: 'parent',
    headId: null,
    deputyIds: [],
    sortOrder,
    layoutColumn,
    isActive: true,
    headName: null,
    deputies: [],
    memberCount: 0,
    children: [],
  };
}

describe('structure-columns (#1483)', () => {
  it('autoColumnCount подбирает 1..6 колонок по числу детей', () => {
    expect(autoColumnCount(6)).toBe(1);
    expect(autoColumnCount(COMB_MIN_CHILDREN)).toBe(2);
    expect(autoColumnCount(10)).toBe(2);
    expect(autoColumnCount(11)).toBe(3);
    expect(autoColumnCount(18)).toBe(3);
    expect(autoColumnCount(24)).toBe(4);
    expect(autoColumnCount(32)).toBe(5);
    expect(autoColumnCount(50)).toBe(6);
  });

  it('resolveChildrenLayout: до 6 детей без ручных колонок → горизонтальный ряд', () => {
    const nodes = Array.from({ length: 6 }, (_, i) => makeNode(`d${i}`, i));
    const layout = resolveChildrenLayout(nodes);
    expect(layout.mode).toBe('row');
    if (layout.mode === 'row')
      expect(layout.items.map((n) => n.id)).toEqual(nodes.map((n) => n.id));
  });

  it('resolveChildrenLayout: 25 детей без ручных колонок → 4 ровные колонки (7+6+6+6)', () => {
    const nodes = Array.from({ length: 25 }, (_, i) => makeNode(`d${i}`, i));
    const layout = resolveChildrenLayout(nodes);
    expect(layout.mode).toBe('comb');
    if (layout.mode === 'comb') {
      expect(layout.columns.map((col) => col.length)).toEqual([7, 6, 6, 6]);
    }
  });

  it('resolveChildrenLayout: ручные колонки сохраняют разную высоту, схлопывают дырки и кладут новые (null) в конец последней', () => {
    const nodes = [
      makeNode('gip-1', 0, 0),
      makeNode('gip-2', 1, 0),
      makeNode('net-1', 2, 3),
      makeNode('net-2', 3, 3),
      makeNode('net-3', 4, 3),
      makeNode('new-1', 5, null),
    ];
    const layout = resolveChildrenLayout(nodes);
    expect(layout.mode).toBe('comb');
    if (layout.mode === 'comb') {
      expect(layout.columns.map((col) => col.map((n) => n.id))).toEqual([
        ['gip-1', 'gip-2'],
        ['net-1', 'net-2', 'net-3', 'new-1'],
      ]);
    }
  });

  it('buildReorderItems в строке работает по визуальному порядку даже при смешении ручной колонки 0 и нового null-отдела', () => {
    const nodes = [makeNode('a', 0), makeNode('b', 1), makeNode('c', 2)];
    expect(buildReorderItems(nodes, 'b', { mode: 'row', targetIndex: 1 })).toBeNull();
    expect(buildReorderItems(nodes, 'b', { mode: 'row', targetIndex: 2 })).toBeNull();
    expect(buildReorderItems(nodes, 'c', { mode: 'row', targetIndex: 0 })).toEqual([
      { id: 'c', sortOrder: 0, layoutColumn: null },
      { id: 'a', sortOrder: 1, layoutColumn: null },
      { id: 'b', sortOrder: 2, layoutColumn: null },
    ]);

    // Сервер отдал новый отдел (sortOrder: 0, layoutColumn: null) первым,
    // но визуально resolveChildrenLayout ставит его в конец ряда после колонки 0.
    const mixed = [makeNode('new-0', 0, null), makeNode('old-1', 0, 0), makeNode('old-2', 1, 0)];
    expect(buildReorderItems(mixed, 'new-0', { mode: 'row', targetIndex: 0 })).toEqual([
      { id: 'new-0', sortOrder: 0, layoutColumn: null },
      { id: 'old-1', sortOrder: 1, layoutColumn: null },
      { id: 'old-2', sortOrder: 2, layoutColumn: null },
    ]);
  });

  it('buildReorderItems в гребёнке переносит между колонками, схлопывает пустую (и сбрасывает в null при < 7) и создаёт новую справа', () => {
    const nodes = [makeNode('a', 0, 0), makeNode('b', 1, 0), makeNode('c', 2, 1)];
    // Перенос единственной карточки колонки 1 в колонку 0 схлопывает в 1 колонку:
    // при < COMB_MIN_CHILDREN сбрасывает layoutColumn в null (чистый возврат в ряд).
    expect(
      buildReorderItems(nodes, 'c', { mode: 'comb', targetColumn: 0, targetIndex: 1 }),
    ).toEqual([
      { id: 'a', sortOrder: 0, layoutColumn: null },
      { id: 'c', sortOrder: 1, layoutColumn: null },
      { id: 'b', sortOrder: 2, layoutColumn: null },
    ]);

    // Создание новой колонки справа из колонки 0.
    expect(
      buildReorderItems(nodes, 'b', { mode: 'comb', targetColumn: 2, targetIndex: 0 }),
    ).toEqual([
      { id: 'a', sortOrder: 0, layoutColumn: 0 },
      { id: 'c', sortOrder: 1, layoutColumn: 1 },
      { id: 'b', sortOrder: 2, layoutColumn: 2 },
    ]);

    // Перенос единственной карточки из последней колонки в «новую» справа — no-op.
    expect(
      buildReorderItems(nodes, 'c', { mode: 'comb', targetColumn: 2, targetIndex: 0 }),
    ).toBeNull();
  });

  it('buildReorderItems ограничивает максимум колонок константой MAX_COMB_COLUMNS', () => {
    const nodes = Array.from({ length: MAX_COMB_COLUMNS + 1 }, (_, i) =>
      makeNode(`d${i}`, i, Math.min(i, MAX_COMB_COLUMNS - 1)),
    );
    expect(
      buildReorderItems(nodes, 'd0', {
        mode: 'comb',
        targetColumn: MAX_COMB_COLUMNS,
        targetIndex: 0,
      }),
    ).toBeNull();
  });

  it('buildStructureLinks помечает колонки гребёнки и combEscape (corridor для не-нижнего, straight для конца короткой колонки)', () => {
    const subA = makeNode('sub-a', 0);
    const subB = makeNode('sub-b', 0);
    const g0 = { ...makeNode('g0', 0, 0), children: [subA] };
    const g1 = makeNode('g1', 1, 0);
    // g2 — последний узел колонки 1, но колонка 1 (длина 1) короче колонки 0 (длина 2) → straight.
    const g2 = { ...makeNode('g2', 2, 1), children: [subB] };
    const proj = { ...makeNode('proj', 0), children: [g0, g1, g2] };

    const links = buildStructureLinks([proj], (n) => n.children);
    expect(links).toEqual([
      { parent: 'proj', child: 'g0', combColumn: 0 },
      { parent: 'proj', child: 'g1', combColumn: 0 },
      { parent: 'proj', child: 'g2', combColumn: 1 },
      { parent: 'g0', child: 'sub-a', combEscape: 'corridor' },
      { parent: 'g2', child: 'sub-b', combEscape: 'straight' },
    ]);
    expect(flattenStructureNodes([proj]).map((n) => n.id)).toEqual([
      'proj',
      'g0',
      'sub-a',
      'g1',
      'g2',
      'sub-b',
    ]);
  });
});
