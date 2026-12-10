import { describe, expect, it } from 'vitest';
import type { Node } from '@xyflow/react';

import { snapDraggedNode, snapToGuides } from './snap-guides.js';

const other = { x: 100, y: 100, w: 208, h: 52 };

describe('snapToGuides', () => {
  it('центр по горизонтали в пределах порога — примагничивает и рисует горизонталь', () => {
    const r = snapToGuides({ x: 500, y: 104, w: 208, h: 52 }, [other], 6);
    expect(r.y).toBe(100);
    expect(r.x).toBe(500);
    expect(r.guides).toEqual([{ orientation: 'h', at: 100, from: 100, to: 708 }]);
  });

  it('разные размеры: центры совпадают (узел меньше выравнивается по центру)', () => {
    const r = snapToGuides({ x: 141, y: 300, w: 128, h: 28 }, [other], 6);
    expect(r.x + 64).toBe(204);
    expect(r.guides[0]).toMatchObject({ orientation: 'v', at: 204, from: 100, to: 328 });
  });

  it('дальше порога — без притяжения и линий', () => {
    const r = snapToGuides({ x: 500, y: 140, w: 208, h: 52 }, [other], 6);
    expect(r).toEqual({ x: 500, y: 140, guides: [] });
  });

  it('выбирает ближайшую линию из нескольких', () => {
    const r = snapToGuides(
      { x: 103, y: 400, w: 208, h: 52 },
      [other, { x: 105, y: 0, w: 208, h: 52 }],
      6,
    );
    expect(r.x).toBe(105);
  });
});

describe('snapDraggedNode (учёт parentId и абсолютных координат)', () => {
  const makeNode = (
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    extra: Partial<Node> = {},
  ): Node => ({
    id,
    position: { x, y },
    measured: { width: w, height: h },
    data: {},
    ...extra,
  });

  it('карточка внутри папки не даёт ложных срабатываний на далёкий статус по локальной координате y=60', () => {
    const statusTop = makeNode('st-1', 100, 60, 200, 52);
    const area = makeNode('area:a1', 500, 400, 300, 320, { draggable: false });
    const childDragging = makeNode('card:c1', 24, 60, 240, 100, { parentId: 'area:a1' });

    const r = snapDraggedNode(childDragging, [statusTop, area, childDragging], [childDragging], 6);
    // В абсолютных координатах карточка на (524, 460) — далеко от статуса на (100, 60).
    expect(r.guides).toEqual([]);
    expect(r.x).toBe(24);
    expect(r.y).toBe(60);
  });

  it('карточка внутри папки выравнивается по соседу и возвращает локальные координаты, а линии — в абсолютных', () => {
    const area = makeNode('area:a1', 500, 400, 300, 360, { draggable: false });
    const sibling = makeNode('card:c1', 24, 60, 240, 100, { parentId: 'area:a1' });
    const dragging = makeNode('card:c2', 28, 200, 240, 100, { parentId: 'area:a1' });

    const r = snapDraggedNode(dragging, [area, sibling, dragging], [dragging], 6);
    // Локальный x примагнитился к 24 (сосед), а вертикальная линия нарисована на абсолютном x = 524.
    expect(r.x).toBe(24);
    expect(r.y).toBe(200);
    expect(r.guides).toEqual([{ orientation: 'v', at: 524, from: 460, to: 700 }]);
  });

  it('перетаскиваемая папка не примагничивается к собственным вложенным карточкам', () => {
    const area = makeNode('area:a1', 500, 400, 300, 220);
    const child = makeNode('card:c1', 24, 60, 240, 100, { parentId: 'area:a1' });

    const r = snapDraggedNode(area, [area, child], [area], 6);
    expect(r.guides).toEqual([]);
  });
});
