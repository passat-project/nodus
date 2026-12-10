import { describe, expect, it } from 'vitest';

import { orthogonalPoints } from './edge-geometry.js';
import {
  dragEdgeSegment,
  edgeSegments,
  extractEdgeWaypoints,
  reanchorWaypoints,
  resolveEdgePoints,
} from './edge-waypoints.js';

describe('edge-waypoints (#1378): свободное перемещение сегментов связей во всех направлениях', () => {
  it('resolveEdgePoints без waypoints возвращает авто-маршрут orthogonalPoints', () => {
    const src = { x: 0, y: 0 };
    const dst = { x: 200, y: 100 };
    expect(resolveEdgePoints(src, 'r', dst, 'l')).toEqual(orthogonalPoints(src, 'r', dst, 'l'));
  });

  it('удлиняет вылет от карточки на «уголке» (перетаскивание вертикального сегмента вправо) и позволяет двигать оба направления', () => {
    // Карточка A (выход справа) → карточка B (вход сверху): «уголок» (0,0) → (100,0) → (100,120).
    const base = orthogonalPoints({ x: 0, y: 0 }, 'r', { x: 100, y: 120 }, 't');
    expect(base).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 120 },
    ]);

    // Тянем вертикальный сегмент 1 (100,0 -> 100,120) вправо до x = 180 — вылет от карточки A удлиняется до 180!
    const extended = dragEdgeSegment(base, 1, 180, 'r', 't');
    expect(extended[0]).toEqual({ x: 0, y: 0 });
    expect(extended[1]).toEqual({ x: 180, y: 0 });
    expect(extended[2]).toEqual({ x: 180, y: 96 });
    expect(extended[3]).toEqual({ x: 100, y: 96 });
    expect(extended[4]).toEqual({ x: 100, y: 120 });

    // Теперь можем потянуть горизонтальный сегмент 2 (180,96 -> 100,96) вверх до y = 50!
    const lifted = dragEdgeSegment(extended, 2, 50, 'r', 't');
    expect(lifted).toEqual([
      { x: 0, y: 0 },
      { x: 180, y: 0 },
      { x: 180, y: 50 },
      { x: 100, y: 50 },
      { x: 100, y: 120 },
    ]);

    // И первый горизонтальный сегмент (0,0 -> 100,0) «уголка» можно потянуть вниз по Y.
    const loweredFirst = dragEdgeSegment(base, 0, 40, 'r', 't');
    expect(loweredFirst).toEqual([
      { x: 0, y: 0 },
      { x: 24, y: 0 },
      { x: 24, y: 40 },
      { x: 100, y: 40 },
      { x: 100, y: 120 },
    ]);
  });

  it('отводит в сторону даже прямую соосную связь (расщепление на П-образный обход)', () => {
    const straight = orthogonalPoints({ x: 0, y: 50 }, 'r', { x: 200, y: 50 }, 'l');
    expect(straight).toEqual([
      { x: 0, y: 50 },
      { x: 200, y: 50 },
    ]);
    const segs = edgeSegments(straight);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.axis).toBe('y');

    const detour = dragEdgeSegment(straight, 0, 120, 'r', 'l');
    expect(detour).toEqual([
      { x: 0, y: 50 },
      { x: 24, y: 50 },
      { x: 24, y: 120 },
      { x: 176, y: 120 },
      { x: 176, y: 50 },
      { x: 200, y: 50 },
    ]);
  });

  it('в обходе «за спиной» двигаются и оба вертикальных вылета (X), и поперечная полка (Y)', () => {
    // Цель левее источника: выход справа (200,0), вход слева (0,0).
    const behind = orthogonalPoints({ x: 200, y: 0 }, 'r', { x: 0, y: 0 }, 'l');
    // (200,0) -> (224,0) -> (224,52) -> (-24,52) -> (-24,0) -> (0,0)
    expect(behind).toHaveLength(6);

    // Удлиняем правый вылет от источника (сегмент 1) до x = 310.
    const longerSrc = dragEdgeSegment(behind, 1, 310, 'r', 'l');
    expect(longerSrc[1]).toEqual({ x: 310, y: 0 });
    expect(longerSrc[2]).toEqual({ x: 310, y: 52 });

    // Поднимаем полку наверх (сегмент 2) в y = -60.
    const upperShelf = dragEdgeSegment(longerSrc, 2, -60, 'r', 'l');
    expect(upperShelf[2]).toEqual({ x: 310, y: -60 });
    expect(upperShelf[3]).toEqual({ x: -24, y: -60 });

    // Удлиняем левый вылет у цели (сегмент 3) влево до x = -90.
    const longerDst = dragEdgeSegment(upperShelf, 3, -90, 'r', 'l');
    expect(longerDst[3]).toEqual({ x: -90, y: -60 });
    expect(longerDst[4]).toEqual({ x: -90, y: 0 });
  });

  it('reanchorWaypoints сохраняет ручные изломы и ортогональность при сдвиге привязанного узла', () => {
    const waypoints = [
      { x: 180, y: 0 },
      { x: 180, y: 80 },
      { x: 100, y: 80 },
    ];
    // Исходный узел сдвинули вниз на +20px (y: 0 -> 20), цель сдвинули вправо на +30px (x: 100 -> 130).
    const moved = reanchorWaypoints({ x: 0, y: 20 }, 'r', { x: 130, y: 120 }, 't', waypoints);
    // Проверяем строгую ортогональность каждого отрезка!
    for (let i = 0; i < moved.length - 1; i += 1) {
      const a = moved[i]!;
      const b = moved[i + 1]!;
      expect(a.x === b.x || a.y === b.y).toBe(true);
    }
    expect(moved[0]).toEqual({ x: 0, y: 20 });
    expect(moved[moved.length - 1]).toEqual({ x: 130, y: 120 });
    // Ручная координата x=180 сохранилась.
    expect(moved[1]).toEqual({ x: 180, y: 20 });
  });

  it('reanchorWaypoints делает безопасный вылет, если узел перенесли за первую вершину', () => {
    const waypoints = [
      { x: 50, y: 0 },
      { x: 50, y: 80 },
    ];
    // Источник уехал вправо за x = 50 (в x = 120).
    const moved = reanchorWaypoints({ x: 120, y: 0 }, 'r', { x: 50, y: 140 }, 't', waypoints);
    expect(moved[0]).toEqual({ x: 120, y: 0 });
    expect(moved[1]!.x).toBeGreaterThanOrEqual(132);
    for (let i = 0; i < moved.length - 1; i += 1) {
      const a = moved[i]!;
      const b = moved[i + 1]!;
      expect(a.x === b.x || a.y === b.y).toBe(true);
    }
  });

  it('extractEdgeWaypoints округляет координаты и схлопывает микроступеньки', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 50.4, y: 0 },
      { x: 50.4, y: 2.1 },
      { x: 120.2, y: 2.1 },
      { x: 120.2, y: 100 },
      { x: 200, y: 100 },
    ];
    const wp = extractEdgeWaypoints(pts, 4);
    expect(wp).toEqual([
      { x: 120, y: 0 },
      { x: 120, y: 100 },
    ]);
  });
});
