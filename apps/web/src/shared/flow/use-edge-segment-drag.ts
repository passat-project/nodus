import { useCallback, useEffect, useRef, useState } from 'react';
import { useReactFlow, useStoreApi } from '@xyflow/react';

import type { FlowPt, FlowSide } from './edge-geometry.js';
import {
  dragEdgeSegment,
  edgeSegments,
  extractEdgeWaypoints,
  type EdgeSegment,
} from './edge-waypoints.js';

/** Экранный порог примагничивания сегмента к краям/центрам узлов и соседним вершинам, px. */
const SEGMENT_SNAP_PX = 6;
/** Минимальный сдвиг указателя до старта перетаскивания сегмента (обычный клик не коммитит излом, W16-22). */
const DRAG_THRESHOLD_PX = 4;

interface DragSession {
  basePoints: readonly FlowPt[];
  segIndex: number;
  axis: 'x' | 'y';
  startX: number;
  startY: number;
  moved: boolean;
  /** Идентификатор активного указателя (`undefined` в синтетических событиях jsdom). */
  pointerId: number | undefined;
  /** Координаты соседних вершин по оси перетаскивания для авто-выравнивания и схлопывания. */
  selfLines: number[];
}

/**
 * Общий контроллер перетаскивания любого сегмента выделенной связи (`TransitionEdge`
 * и `SchemeEdge`, #1378):
 * - строит невидимые хит-полосы на каждом сегменте ломаной с курсором `ew-resize`/`ns-resize`;
 * - магнитит координату к краям и центрам узлов + к соседним вершинам самой связи;
 * - отслеживает активный драг через подписки `window` (`pointermove`/`pointerup`/`pointercancel`),
 *   чтобы схлопывание ломаной (например, 5 сегментов → 1) и размонтирование исходного `<path>`
 *   во время перетаскивания никогда не теряли завершение жеста и не «залипали» `dragPoints`;
 * - по двойному клику сбрасывает ручные изломы в авто-маршрут.
 */
export function useEdgeSegmentDrag({
  points,
  sSide,
  dSide,
  selected,
  onWaypoints,
}: {
  points: readonly FlowPt[];
  sSide: FlowSide;
  dSide: FlowSide;
  selected: boolean | undefined;
  onWaypoints?: (waypoints: FlowPt[] | null) => void;
}) {
  const { screenToFlowPosition, getZoom } = useReactFlow();
  const storeApi = useStoreApi();
  const [dragPoints, setDragPoints] = useState<FlowPt[] | null>(null);
  const sessionRef = useRef<DragSession | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // Держим свежие зависимости в ref, чтобы window-обработчики не читали устаревшее замыкание.
  const latestRef = useRef({ sSide, dSide, onWaypoints, screenToFlowPosition, getZoom });
  latestRef.current = { sSide, dSide, onWaypoints, screenToFlowPosition, getZoom };

  const activePoints = dragPoints ?? points;
  const active = Boolean(selected && onWaypoints);
  const segments: EdgeSegment[] = active ? edgeSegments(activePoints) : [];

  /** Снимает глобальные подписки `window` активной сессии перетаскивания. */
  const stopListening = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  useEffect(() => () => stopListening(), [stopListening]);

  // Снятие выделения связи или отзыв `onWaypoints` во время перетаскивания чисто отменяет жест (W16-22).
  useEffect(() => {
    if (!active) {
      sessionRef.current = null;
      stopListening();
      setDragPoints(null);
    }
  }, [active, stopListening]);

  /** Вычисляет примагниченную координату курсора по оси перетаскивания сегмента. */
  const snappedCoord = useCallback(
    (clientX: number, clientY: number, session: DragSession): number => {
      const { screenToFlowPosition: toFlow, getZoom: zoomOf } = latestRef.current;
      const p = toFlow({ x: clientX, y: clientY });
      const axis = session.axis;
      const threshold = SEGMENT_SNAP_PX / (zoomOf() || 1);
      let best: { line: number; d: number } | null = null;

      // 1. Магнит к краям и центрам узлов на холсте.
      for (const node of storeApi.getState().nodeLookup.values()) {
        const pos = node.internals.positionAbsolute;
        const size = axis === 'x' ? (node.measured.width ?? 0) : (node.measured.height ?? 0);
        for (const line of [pos[axis], pos[axis] + size / 2, pos[axis] + size]) {
          const d = Math.abs(line - p[axis]);
          if (d <= threshold && (!best || d < best.d)) best = { line, d };
        }
      }

      // 2. Магнит к координатам других вершин самой ломаной (позволяет выровнять и схлопнуть ступеньку).
      for (const line of session.selfLines) {
        const d = Math.abs(line - p[axis]);
        if (d <= threshold && (!best || d < best.d)) best = { line, d };
      }

      return best ? best.line : p[axis];
    },
    [storeApi],
  );

  /** Возвращает pointer-обработчики для конкретного сегмента выделенной связи. */
  const handlersForSegment = (seg: EdgeSegment) => ({
    onPointerDown: (event: React.PointerEvent) => {
      if (event.button !== 0 || !latestRef.current.onWaypoints) return;
      event.stopPropagation();
      event.preventDefault();
      stopListening();

      // Фиксируем исходную ломаную в момент старта перетаскивания, чтобы в `pointermove`
      // не накапливать лишние точки при расщеплении крайних сегментов.
      const basePoints = points;
      const selfLines = basePoints
        .filter((_, idx) => idx !== seg.index && idx !== seg.index + 1)
        .map((pt) => pt[seg.axis]);
      const session: DragSession = {
        basePoints,
        segIndex: seg.index,
        axis: seg.axis,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
        pointerId: event.pointerId,
        selfLines,
      };
      sessionRef.current = session;

      const matchesPointer = (e: PointerEvent) =>
        session.pointerId === undefined ||
        e.pointerId === undefined ||
        e.pointerId === session.pointerId;

      const cancelSession = () => {
        if (!sessionRef.current) return;
        sessionRef.current = null;
        stopListening();
        setDragPoints(null);
      };

      const handleMove = (e: PointerEvent) => {
        const cur = sessionRef.current;
        if (!cur || !matchesPointer(e)) return;
        if (!cur.moved) {
          if (Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY) < DRAG_THRESHOLD_PX) {
            return;
          }
          cur.moved = true;
        }
        const { sSide: s, dSide: d } = latestRef.current;
        const coord = snappedCoord(e.clientX, e.clientY, cur);
        setDragPoints(dragEdgeSegment(cur.basePoints, cur.segIndex, coord, s, d));
      };

      const handleUp = (e: PointerEvent) => {
        const cur = sessionRef.current;
        if (!cur || !matchesPointer(e)) return;
        sessionRef.current = null;
        stopListening();
        const { sSide: s, dSide: d, onWaypoints: commit } = latestRef.current;
        if (!commit || !cur.moved) {
          setDragPoints(null);
          return;
        }
        const coord = snappedCoord(e.clientX, e.clientY, cur);
        const finalPoints = dragEdgeSegment(cur.basePoints, cur.segIndex, coord, s, d);
        setDragPoints(null);
        const nextWaypoints = extractEdgeWaypoints(finalPoints);
        const prevWaypoints = extractEdgeWaypoints(cur.basePoints);
        if (JSON.stringify(nextWaypoints) !== JSON.stringify(prevWaypoints)) {
          commit(nextWaypoints);
        }
      };

      const handleCancel = (e: PointerEvent) => {
        if (!sessionRef.current || !matchesPointer(e)) return;
        cancelSession();
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !sessionRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        cancelSession();
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleCancel);
      window.addEventListener('blur', cancelSession);
      window.addEventListener('keydown', handleKeyDown, true);
      cleanupRef.current = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleCancel);
        window.removeEventListener('blur', cancelSession);
        window.removeEventListener('keydown', handleKeyDown, true);
      };
    },
    onDoubleClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      sessionRef.current = null;
      stopListening();
      setDragPoints(null);
      latestRef.current.onWaypoints?.(null);
    },
  });

  return { activePoints, segments, handlersForSegment };
}
