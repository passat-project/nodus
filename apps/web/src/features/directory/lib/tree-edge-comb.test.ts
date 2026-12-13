import { describe, expect, it } from 'vitest';

import { buildTreeEdges, type TreeBox, type TreeLink } from './tree-edge-geometry.js';
import { COMB_CORRIDOR_OFFSET, COMB_RAIL_OFFSET } from './tree-edge-comb.js';

function box(left: number, top: number, width = 288, height = 240): TreeBox {
  return { x: left + width / 2, y: top, h: height, left, right: left + width };
}

describe('колоночная гребёнка и обводной ствол в buildTreeEdges (#1483)', () => {
  it('строит верхнюю шину, вертикальные гребёнки и боковые порты слева для 2 колонок', () => {
    const pos = new Map<string, TreeBox>([
      ['parent', box(400, 100)], // center 544, bottom 340
      ['c0-0', box(120, 440)], // left 120 → rail ~100
      ['c0-1', box(120, 700)],
      ['c1-0', box(700, 440)], // left 700 → rail ~680
      ['c1-1', box(700, 700)],
    ]);
    const links: TreeLink[] = [
      { parent: 'parent', child: 'c0-0', combColumn: 0 },
      { parent: 'parent', child: 'c0-1', combColumn: 0 },
      { parent: 'parent', child: 'c1-0', combColumn: 1 },
      { parent: 'parent', child: 'c1-1', combColumn: 1 },
    ];

    const result = buildTreeEdges(pos, links, 1);

    // 4 боковых порта строго на левой грани карточек (left - 1) по вертикальному центру.
    expect(result.ports).toEqual([
      { key: 'port-c0-0', x: 119, y: 560.5 },
      { key: 'port-c0-1', x: 119, y: 820.5 },
      { key: 'port-c1-0', x: 699, y: 560.5 },
      { key: 'port-c1-1', x: 699, y: 820.5 },
    ]);
    // Есть обе вертикальные шины колонок и 4 отвода, а также 4 маршрута вспышки.
    expect(result.segments.some((s) => s.key === 'comb-rail-parent-0')).toBe(true);
    expect(result.segments.some((s) => s.key === 'comb-rail-parent-1')).toBe(true);
    expect(result.segments.filter((s) => s.key.startsWith('comb-arm-'))).toHaveLength(4);
    expect(result.routes).toHaveLength(4);
    for (const route of result.routes) {
      expect(route.length).toBeGreaterThan(0);
      expect(route.d.startsWith('M 544.5 340')).toBe(true);
    }
    expect(COMB_RAIL_OFFSET).toBeGreaterThan(0);
  });

  it('единственная колонка под стволом родителя — прямая вертикальная шина без перекладины', () => {
    const pos = new Map<string, TreeBox>([
      ['parent', box(400 - COMB_RAIL_OFFSET - 144, 100)], // x = 400 - COMB_RAIL_OFFSET
      ['c0-0', box(400, 440)],
      ['c0-1', box(400, 700)],
    ]);
    const result = buildTreeEdges(
      pos,
      [
        { parent: 'parent', child: 'c0-0', combColumn: 0 },
        { parent: 'parent', child: 'c0-1', combColumn: 0 },
      ],
      1,
    );
    expect(result.segments.some((s) => s.key === 'trunk-parent')).toBe(true);
    expect(result.segments.some((s) => s.key.startsWith('bus-'))).toBe(false);
    expect(result.routes).toHaveLength(2);
  });

  it('все колонки с одной стороны от ствола — односторонний поворот без слияния', () => {
    const pos = new Map<string, TreeBox>([
      ['parent', box(50, 100)], // center 194
      ['c0-0', box(400, 440)],
      ['c1-0', box(760, 440)],
    ]);
    const result = buildTreeEdges(
      pos,
      [
        { parent: 'parent', child: 'c0-0', combColumn: 0 },
        { parent: 'parent', child: 'c1-0', combColumn: 1 },
      ],
      1,
    );
    expect(result.segments.some((s) => s.key === 'bus-parent')).toBe(true);
    expect(result.routes).toHaveLength(2);
  });

  it('раскрытый узел НЕ последний в колонке получает обводной ствол по правому коридору и непрерывный маршрут вспышки', () => {
    const pos = new Map<string, TreeBox>([
      ['mid', box(120, 440)], // right 408, bottom 680 → corridor ~418
      ['sub-1', box(520, 1100)], // все дети справа от коридора (односторонняя ветка orthPath)
      ['sub-2', box(860, 1100)],
    ]);
    const result = buildTreeEdges(
      pos,
      [
        { parent: 'mid', child: 'sub-1', combEscape: 'corridor' },
        { parent: 'mid', child: 'sub-2', combEscape: 'corridor' },
      ],
      1,
    );
    const escape = result.segments.find((s) => s.key === 'escape-mid');
    expect(escape).toBeDefined();
    expect(escape?.d).toContain(`${408 + COMB_CORRIDOR_OFFSET}`);
    expect(result.routes).toHaveLength(2);
    for (const route of result.routes) {
      expect(route.d.startsWith('M 264.5 680')).toBe(true);
      // После склейки с orthPath не должно оставаться второго `M` (разрыва subpath).
      expect(route.d.match(/\bM/g)).toHaveLength(1);
      expect(route.length).toBeGreaterThan(400);
    }
  });

  it('последний узел короткой колонки (combEscape: straight) опускает шину строго ниже длинных колонок для row и comb', () => {
    // Короткая колонка заканчивается на y=680, соседняя длинная — на y=1000, дети начинаются на y=1100.
    const posRow = new Map<string, TreeBox>([
      ['short-last', box(700, 440)], // center 844, bottom 680
      ['sub-l', box(200, 1100)],
      ['sub-r', box(600, 1100)],
    ]);
    const rowRes = buildTreeEdges(
      posRow,
      [
        { parent: 'short-last', child: 'sub-l', combEscape: 'straight' },
        { parent: 'short-last', child: 'sub-r', combEscape: 'straight' },
      ],
      1,
    );
    const straightRow = rowRes.segments.find((s) => s.key === 'escape-short-last');
    expect(straightRow?.d).toMatch(/^M 844\.5 680 V /);
    // Шина дочернего ряда лежит ниже 1000 (в полосе над y=1100), не пересекая длинные колонки.
    const busRow = rowRes.segments.find((s) => s.key === 'bus-short-last');
    expect(busRow).toBeDefined();
    const rowBusY = Number(busRow?.d.match(/M [\d.-]+ ([\d.-]+)/)?.[1]);
    expect(rowBusY).toBeGreaterThan(1000);
    expect(rowBusY).toBeLessThan(1100);
    for (const route of rowRes.routes) {
      expect(route.d.match(/\bM/g)).toHaveLength(1);
    }

    // Аналогично когда дочерний уровень — тоже колоночная гребёнка.
    const posComb = new Map<string, TreeBox>([
      ['short-last', box(700, 440)],
      ['k0', box(200, 1100)],
      ['k1', box(600, 1100)],
    ]);
    const combRes = buildTreeEdges(
      posComb,
      [
        { parent: 'short-last', child: 'k0', combColumn: 0, combEscape: 'straight' },
        { parent: 'short-last', child: 'k1', combColumn: 1, combEscape: 'straight' },
      ],
      1,
    );
    const busComb = combRes.segments.find((s) => s.key === 'bus-short-last');
    expect(busComb).toBeDefined();
    const combBusY = Number(busComb?.d.match(/M [\d.-]+ ([\d.-]+)/)?.[1]);
    expect(combBusY).toBeGreaterThan(1000);
    expect(combBusY).toBeLessThan(1100);
  });
});
