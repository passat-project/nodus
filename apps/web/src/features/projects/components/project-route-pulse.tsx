import { useEffect, useRef } from 'react';
import type { RouteGraphEdge } from '../lib/project-route-geometry.js';

/** Длительность прорисовки подсвеченной связи при наведении (сек). */
const DRAW_S = 0.36;
/** Длительность одного плавного пробега импульса при наведении (сек). */
const HOVER_PULSE_S = 1.15;
/** Мягкая пауза между циклами импульса при удержании курсора (сек). */
const HOVER_PAUSE_S = 0.45;
/** Длительность яркого импульса при нажатии кнопки перехода (сек). */
export const FIRE_PULSE_S = 0.38;

/** Плавная кривая движения импульса (медленный разгон и мягкое торможение). */
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * Слой фирменного импульса Nodus по активному ребру графа (#856):
 * использует `requestAnimationFrame` + `path.getPointAtLength` (без SMIL-ловушек),
 * точка старта берётся строго из первого `now` кадра `rAF`.
 * - при наведении на открытую кнопку — плавная прорисовка связи и медленный
 *   циклический световой импульс от текущего этапа к целевому;
 * - при нажатии — быстрый яркий пробег импульса к целевому узлу;
 * - при наведении на заблокированную кнопку — янтарный пунктир без шарика.
 */
export function RoutePulseLayer({
  edge,
  blocked,
  firing,
}: {
  edge: RouteGraphEdge;
  blocked: boolean;
  firing: boolean;
}) {
  const pathRef = useRef<SVGPathElement>(null);
  const dotRef = useRef<SVGCircleElement>(null);
  const haloRef = useRef<SVGCircleElement>(null);

  useEffect(() => {
    const path = pathRef.current;
    const dot = dotRef.current;
    const halo = haloRef.current;
    if (!path) return;

    // Заблокированная связь или режим сниженного движения — статичная подсветка без бегущей точки.
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (blocked || reducedMotion) {
      path.style.strokeDashoffset = '0';
      if (dot) dot.style.opacity = '0';
      if (halo) halo.style.opacity = '0';
      return;
    }

    const totalLength =
      typeof path.getTotalLength === 'function' ? path.getTotalLength() : edge.length;
    if (totalLength <= 0) return;

    let rafId = 0;
    let startedAt: number | null = null;
    path.style.strokeDashoffset = '1';

    const frame = (now: number) => {
      if (startedAt === null) startedAt = now;
      const elapsed = Math.max(0, (now - startedAt) / 1000);

      // Фаза прорисовки самой линии-трассы.
      const drawDur = firing ? FIRE_PULSE_S * 0.7 : DRAW_S;
      const drawProgress = Math.min(1, elapsed / drawDur);
      path.style.strokeDashoffset = String(1 - easeInOutCubic(drawProgress));

      // Фаза движения световой точки-импульса вдоль трассы.
      if (dot && halo && typeof path.getPointAtLength === 'function') {
        let pulseProgress: number;
        let visible = true;
        if (firing) {
          pulseProgress = Math.min(1, elapsed / FIRE_PULSE_S);
        } else {
          const cycle = HOVER_PULSE_S + HOVER_PAUSE_S;
          const phase = elapsed % cycle;
          if (phase <= HOVER_PULSE_S) {
            pulseProgress = phase / HOVER_PULSE_S;
          } else {
            pulseProgress = 1;
            visible = false;
          }
        }
        const pt = path.getPointAtLength(easeInOutCubic(pulseProgress) * totalLength);
        dot.setAttribute('cx', String(pt.x));
        dot.setAttribute('cy', String(pt.y));
        halo.setAttribute('cx', String(pt.x));
        halo.setAttribute('cy', String(pt.y));
        const edgeFade =
          firing || pulseProgress < 0.92 ? 1 : Math.max(0, (1 - pulseProgress) / 0.08);
        dot.style.opacity = visible ? String(edgeFade) : '0';
        halo.style.opacity = visible ? String(0.28 * edgeFade) : '0';
      }

      if (firing && elapsed >= FIRE_PULSE_S) {
        path.style.strokeDashoffset = '0';
        return;
      }
      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, [edge.d, edge.length, blocked, firing]);

  return (
    <g data-route-pulse={edge.key}>
      <path
        ref={pathRef}
        d={edge.d}
        fill="none"
        stroke={blocked ? 'var(--warning)' : firing ? 'var(--primary)' : 'var(--foreground)'}
        strokeWidth={firing ? 2 : 1.5}
        strokeDasharray={blocked ? '4 3' : 1}
        pathLength={blocked ? undefined : 1}
        style={{
          filter: blocked ? undefined : 'drop-shadow(0 0 6px var(--glow))',
        }}
      />
      <circle
        ref={haloRef}
        r={firing ? 9 : 7}
        cx={edge.start.x}
        cy={edge.start.y}
        fill="var(--primary)"
        style={{ opacity: 0 }}
      />
      <circle
        ref={dotRef}
        data-route-pulse-dot
        r={firing ? 3.5 : 3}
        cx={edge.start.x}
        cy={edge.start.y}
        fill={firing ? 'var(--primary)' : 'var(--port)'}
        style={{ opacity: 0, filter: 'drop-shadow(0 0 6px var(--glow))' }}
      />
    </g>
  );
}
