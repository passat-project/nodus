import {
  OFFSET_MIN,
  orthogonalPoints,
  simplify,
  type FlowPt,
  type FlowSide,
  type OrthogonalOptions,
} from './edge-geometry.js';

/**
 * Свободная ортогональная ломаная с ручными вершинами (`waypoints`, #1378):
 * позволяет пользователю перетаскивать любой сегмент выделенной связи поперёк
 * его ориентации (`x` для вертикальных, `y` для горизонтальных), удлиняя вылеты
 * от узлов и отводя в сторону даже прямую связь. При перетаскивании привязанного
 * узла крайние сегменты адаптируются к новым координатам порта, сохраняя ручные
 * изломы и ортогональность.
 */

const DIR: Record<FlowSide, FlowPt> = {
  t: { x: 0, y: -1 },
  r: { x: 1, y: 0 },
  b: { x: 0, y: 1 },
  l: { x: -1, y: 0 },
};

const EPS = 0.5;
/** Максимальное число сохраняемых промежуточных вершин (зеркало контракта). */
export const MAX_EDGE_WAYPOINTS = 20;
/** Стандартный минимальный вылет при расщеплении крайнего сегмента у порта. */
const DEFAULT_STUB = 24;

/** Описание одного перетаскиваемого отрезка ортогональной ломаной. */
export interface EdgeSegment {
  /** Индекс начальной вершины отрезка в массиве `points`. */
  index: number;
  a: FlowPt;
  b: FlowPt;
  /** Ось перемещения отрезка: вертикальный тянется по `x`, горизонтальный — по `y`. */
  axis: 'x' | 'y';
}

/** Является ли сторона порта горизонтальной (`l` или `r`). */
function isHorizontalSide(side: FlowSide): boolean {
  return side === 'l' || side === 'r';
}

/** Возвращает копию точки с обновлённой координатой по одной оси. */
function withCoord(pt: FlowPt, axis: 'x' | 'y', value: number): FlowPt {
  return axis === 'x' ? { x: value, y: pt.y } : { x: pt.x, y: value };
}

/** Ограничивает координату, чтобы вылет от порта вдоль его направления был не короче `OFFSET_MIN`. */
function clampFromPort(value: number, origin: number, dir: number): number {
  return dir > 0 ? Math.max(origin + OFFSET_MIN, value) : Math.min(origin - OFFSET_MIN, value);
}

/**
 * Адаптирует сохранённые промежуточные вершины `waypoints` к актуальным координатам
 * портов `src` и `dst`, сохраняя ортогональность выхода/входа и ручные изломы.
 */
export function reanchorWaypoints(
  src: FlowPt,
  sSide: FlowSide,
  dst: FlowPt,
  dSide: FlowSide,
  waypoints: readonly FlowPt[],
): FlowPt[] {
  if (waypoints.length === 0) return [src, dst];
  const pts: FlowPt[] = waypoints.map((p) => ({ x: p.x, y: p.y }));

  // 1. Привязка начала к порту `src`.
  const sHoriz = isHorizontalSide(sSide);
  const sAlong: 'x' | 'y' = sHoriz ? 'x' : 'y';
  const sCross: 'x' | 'y' = sHoriz ? 'y' : 'x';
  const sDir = DIR[sSide][sAlong];
  const first = pts[0]!;
  const sAhead = (first[sAlong] - src[sAlong]) * sDir >= OFFSET_MIN - EPS;
  if (sAhead) {
    // Если отрезок `pts[0] → pts[1]` шёл поперёк `sAlong` (обычный случай),
    // просто подтягиваем первую вершину на линию порта; иначе вставляем угол.
    const next = pts[1];
    const nextPerp = next ? Math.abs(next[sAlong] - first[sAlong]) < EPS : true;
    if (nextPerp) {
      pts[0] = withCoord(first, sCross, src[sCross]);
    } else {
      pts.unshift(withCoord(first, sCross, src[sCross]));
    }
  } else {
    // Порт перетащили за первую вершину — делаем чистый вылет наружу на `OFFSET_MIN`.
    // Если `first` лежит на той же линии, что и порт, уходим на уровень следующей вершины,
    // чтобы `simplify` не схлопнул вылет обратно сквозь узел.
    const sg = withCoord(src, sAlong, src[sAlong] + sDir * OFFSET_MIN);
    const sameCross = Math.abs(first[sCross] - src[sCross]) < OFFSET_MIN;
    const nextCross = pts[1]?.[sCross] ?? dst[sCross];
    const bypassCross = sameCross
      ? Math.abs(nextCross - src[sCross]) >= OFFSET_MIN
        ? nextCross
        : src[sCross] + 40
      : first[sCross];
    if (sameCross) pts[0] = withCoord(first, sCross, bypassCross);
    const bridge = withCoord(sg, sCross, bypassCross);
    pts.unshift(sg, bridge);
  }

  // 2. Привязка конца к порту `dst` (симметрично).
  const dHoriz = isHorizontalSide(dSide);
  const dAlong: 'x' | 'y' = dHoriz ? 'x' : 'y';
  const dCross: 'x' | 'y' = dHoriz ? 'y' : 'x';
  const dDir = DIR[dSide][dAlong];
  const last = pts[pts.length - 1]!;
  const dAhead = (last[dAlong] - dst[dAlong]) * dDir >= OFFSET_MIN - EPS;
  if (dAhead) {
    const prev = pts[pts.length - 2];
    const prevPerp = prev ? Math.abs(prev[dAlong] - last[dAlong]) < EPS : true;
    if (prevPerp) {
      pts[pts.length - 1] = withCoord(last, dCross, dst[dCross]);
    } else {
      pts.push(withCoord(last, dCross, dst[dCross]));
    }
  } else {
    const tg = withCoord(dst, dAlong, dst[dAlong] + dDir * OFFSET_MIN);
    const sameCross = Math.abs(last[dCross] - dst[dCross]) < OFFSET_MIN;
    const prevCross = pts[pts.length - 2]?.[dCross] ?? src[dCross];
    const bypassCross = sameCross
      ? Math.abs(prevCross - dst[dCross]) >= OFFSET_MIN
        ? prevCross
        : dst[dCross] + 40
      : last[dCross];
    if (sameCross) pts[pts.length - 1] = withCoord(last, dCross, bypassCross);
    const bridge = withCoord(tg, dCross, bypassCross);
    pts.push(bridge, tg);
  }

  return simplify([src, ...pts, dst]);
}

/**
 * Вычисляет итоговую ортогональную ломаную ребра: при наличии ручных `waypoints`
 * использует их с привязкой к текущим портам, иначе строит авто-маршрут `orthogonalPoints`.
 */
export function resolveEdgePoints(
  src: FlowPt,
  sSide: FlowSide,
  dst: FlowPt,
  dSide: FlowSide,
  options: OrthogonalOptions & { waypoints?: readonly FlowPt[] | null } = {},
): FlowPt[] {
  if (options.waypoints && options.waypoints.length > 0) {
    return reanchorWaypoints(src, sSide, dst, dSide, options.waypoints);
  }
  return orthogonalPoints(src, sSide, dst, dSide, options);
}

/** Возвращает все невырожденные отрезки ломаной и ось их перетаскивания. */
export function edgeSegments(points: readonly FlowPt[]): EdgeSegment[] {
  const out: EdgeSegment[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    if (dx < 1 && dy < 1) continue;
    // Горизонтальный отрезок двигается по `y` (вверх/вниз), вертикальный — по `x` (влево/вправо).
    out.push({ index: i, a, b, axis: dy <= dx ? 'y' : 'x' });
  }
  return out;
}

/** Вычисляет безопасную длину вылета при расщеплении крайнего сегмента у порта. */
function splitStub(length: number, divisor: number): number {
  return Math.max(OFFSET_MIN, Math.min(DEFAULT_STUB, Math.floor(length / divisor)));
}

/**
 * Перетаскивает указанный отрезок `segIndex` ортогональной ломаной на координату
 * `targetCoord` по его перпендикулярной оси. Крайние отрезки (и прямая связь)
 * автоматически расщепляются с вылетом `OFFSET_MIN` от порта.
 */
export function dragEdgeSegment(
  basePoints: readonly FlowPt[],
  segIndex: number,
  targetCoord: number,
  sSide: FlowSide,
  dSide: FlowSide,
): FlowPt[] {
  const m = basePoints.length;
  if (m < 2 || segIndex < 0 || segIndex >= m - 1) return [...basePoints];

  const a = basePoints[segIndex]!;
  const b = basePoints[segIndex + 1]!;
  const isHoriz = Math.abs(b.y - a.y) <= Math.abs(b.x - a.x);
  const dragAxis: 'x' | 'y' = isHoriz ? 'y' : 'x';
  const alongAxis: 'x' | 'y' = isHoriz ? 'x' : 'y';
  const sd = DIR[sSide];
  const dd = DIR[dSide];
  const src = basePoints[0]!;
  const dst = basePoints[m - 1]!;
  let coord = Math.round(targetCoord);

  // Случай 1: прямая связь из 2 точек — расщепляем в П-образный обход с вылетами у обоих портов.
  if (m === 2) {
    if (Math.abs(coord - a[dragAxis]) < 2) return [...basePoints];
    const dist = Math.abs(b[alongAxis] - a[alongAxis]);
    const stub = splitStub(dist, 3);
    const sg = { x: src.x + sd.x * stub, y: src.y + sd.y * stub };
    const tg = { x: dst.x + dd.x * stub, y: dst.y + dd.y * stub };
    const res = simplify([
      src,
      sg,
      withCoord(sg, dragAxis, coord),
      withCoord(tg, dragAxis, coord),
      tg,
      dst,
    ]);
    return res.length - 2 <= MAX_EDGE_WAYPOINTS ? res : [...basePoints];
  }

  // Случай 2: крайний сегмент у источника (`src → p1`).
  if (segIndex === 0) {
    if (Math.abs(coord - a[dragAxis]) < 2) return [...basePoints];
    // У «уголка» (m === 3) второй сегмент входит в `dst` вдоль `dragAxis` — не заезжаем за порт цели.
    if (m === 3 && isHorizontalSide(dSide) === (dragAxis === 'x')) {
      coord = clampFromPort(coord, dst[dragAxis], dd[dragAxis]);
    }
    const stub = splitStub(Math.abs(b[alongAxis] - a[alongAxis]), 2);
    const sg = { x: src.x + sd.x * stub, y: src.y + sd.y * stub };
    const res = simplify([
      src,
      sg,
      withCoord(sg, dragAxis, coord),
      withCoord(b, dragAxis, coord),
      ...basePoints.slice(2),
    ]);
    return res.length - 2 <= MAX_EDGE_WAYPOINTS ? res : [...basePoints];
  }

  // Случай 3: крайний сегмент у цели (`p_{m-2} → dst`).
  if (segIndex === m - 2) {
    if (Math.abs(coord - b[dragAxis]) < 2) return [...basePoints];
    // У «уголка» (m === 3) первый сегмент выходит из `src` вдоль `dragAxis` — не заезжаем за порт источника.
    if (m === 3 && isHorizontalSide(sSide) === (dragAxis === 'x')) {
      coord = clampFromPort(coord, src[dragAxis], sd[dragAxis]);
    }
    const stub = splitStub(Math.abs(b[alongAxis] - a[alongAxis]), 2);
    const tg = { x: dst.x + dd.x * stub, y: dst.y + dd.y * stub };
    const res = simplify([
      ...basePoints.slice(0, m - 2),
      withCoord(a, dragAxis, coord),
      withCoord(tg, dragAxis, coord),
      tg,
      dst,
    ]);
    return res.length - 2 <= MAX_EDGE_WAYPOINTS ? res : [...basePoints];
  }

  // Случай 4: внутренний сегмент — сдвигаем обе его вершины, удлиняя/укорачивая соседние участки.
  if (segIndex === 1 && isHorizontalSide(sSide) === (dragAxis === 'x')) {
    coord = clampFromPort(coord, src[dragAxis], sd[dragAxis]);
  }
  if (segIndex === m - 3 && isHorizontalSide(dSide) === (dragAxis === 'x')) {
    coord = clampFromPort(coord, dst[dragAxis], dd[dragAxis]);
  }

  const next = basePoints.map((p, idx) =>
    idx === segIndex || idx === segIndex + 1 ? withCoord(p, dragAxis, coord) : p,
  );
  const res = simplify(next);
  return res.length - 2 <= MAX_EDGE_WAYPOINTS ? res : [...basePoints];
}

/**
 * Извлекает округлённые внутренние вершины ломаной (без `src` и `dst`) для сохранения
 * в контракте, схлопывая микроступеньки короче `collapsePx`.
 */
export function extractEdgeWaypoints(points: readonly FlowPt[], collapsePx = 4): FlowPt[] {
  if (points.length <= 2) return [];
  const rounded = points.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  // Схлопываем пары соседних внутренних вершин, почти совпадающих по одной из осей,
  // чтобы убрать паразитные ступеньки после ручного выравнивания.
  const pts = [...rounded];
  for (let i = 1; i < pts.length - 2; i += 1) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    const after = pts[i + 2]!;
    const segLen = Math.hypot(next.x - cur.x, next.y - cur.y);
    if (segLen >= collapsePx) continue;
    const isVert = Math.abs(next.x - cur.x) < EPS;
    if (isVert && Math.abs(prev.y - cur.y) < EPS && Math.abs(next.y - after.y) < EPS) {
      pts[i + 1] = { x: next.x, y: cur.y };
      if (i + 2 < pts.length - 1) pts[i + 2] = { x: after.x, y: cur.y };
    } else if (!isVert && Math.abs(prev.x - cur.x) < EPS && Math.abs(next.x - after.x) < EPS) {
      pts[i + 1] = { x: cur.x, y: next.y };
      if (i + 2 < pts.length - 1) pts[i + 2] = { x: cur.x, y: after.y };
    }
  }
  const clean = simplify(pts);
  return clean.slice(1, -1).slice(0, MAX_EDGE_WAYPOINTS);
}
