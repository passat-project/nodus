import type { FlowPt, FlowSide } from './edge-geometry.js';

/** Число сегментов сэмплирования кубической кривой Безье для точного скольжения подписи вдоль дуги. */
const BEZIER_SAMPLES = 32;
/** Коэффициент кривизны, совпадающий с формулой React Flow `getBezierPath`. */
const BEZIER_CURVATURE = 0.25;
/** Минимальный вылет касательной, когда оба порта смотрят в одну сторону (U-дуга). */
const SAME_SIDE_MIN_OFFSET = 48;

/** Вычисляет длину касательной для заданного расстояния по оси выхода/входа порта. */
function controlOffset(distance: number, curvature = BEZIER_CURVATURE): number {
  if (distance >= 0) return 0.5 * distance;
  return curvature * 25 * Math.sqrt(-distance);
}

/** Вычисляет контрольную точку кубической кривой Безье от порта `from` в направлении `side`. */
function controlPoint(from: FlowPt, side: FlowSide, to: FlowPt, sameSide: boolean): FlowPt {
  const minOff = sameSide ? SAME_SIDE_MIN_OFFSET : 24;
  switch (side) {
    case 'l':
      return { x: from.x - Math.max(minOff, controlOffset(from.x - to.x)), y: from.y };
    case 'r':
      return { x: from.x + Math.max(minOff, controlOffset(to.x - from.x)), y: from.y };
    case 't':
      return { x: from.x, y: from.y - Math.max(minOff, controlOffset(from.y - to.y)) };
    case 'b':
      return { x: from.x, y: from.y + Math.max(minOff, controlOffset(to.y - from.y)) };
  }
}

/** Точка кубической кривой Безье `B(u)` при параметре `u ∈ [0, 1]`. */
function cubicAt(p0: FlowPt, c1: FlowPt, c2: FlowPt, p3: FlowPt, u: number): FlowPt {
  const m = 1 - u;
  const m2 = m * m;
  const u2 = u * u;
  return {
    x: m2 * m * p0.x + 3 * m2 * u * c1.x + 3 * m * u2 * c2.x + u2 * u * p3.x,
    y: m2 * m * p0.y + 3 * m2 * u * c1.y + 3 * m * u2 * c2.y + u2 * u * p3.y,
  };
}

/**
 * Геометрия плавной дуги Безье между портами `src` и `dst` (#1389):
 * - `path` — чистая SVG-команда `M … C …` для `<BaseEdge>`;
 * - `points` — плотная аппроксимация дуги (`32` сегмента), чтобы существующие `pointAt` и `projectT`
 *   размещали и плавно перетаскивали пузырь подписи строго вдоль всей дуги.
 */
export function bezierEdgeGeometry(
  src: FlowPt,
  sSide: FlowSide,
  dst: FlowPt,
  dSide: FlowSide,
): { path: string; points: FlowPt[] } {
  const sameSide = sSide === dSide;
  const c1 = controlPoint(src, sSide, dst, sameSide);
  const c2 = controlPoint(dst, dSide, src, sameSide);
  const path = `M ${src.x} ${src.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${dst.x} ${dst.y}`;
  const points: FlowPt[] = [];
  for (let i = 0; i <= BEZIER_SAMPLES; i += 1) {
    points.push(cubicAt(src, c1, c2, dst, i / BEZIER_SAMPLES));
  }
  return { path, points };
}
