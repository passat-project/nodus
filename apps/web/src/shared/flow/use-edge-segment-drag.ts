import { useRef, useState } from 'react';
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

interface DragSession {
  basePoints: readonly FlowPt[];
  segIndex: number;
  axis: 'x' | 'y';
  /** Координаты соседних вершин по оси перетаскивания для авто-выравнивания и схлопывания. */
  selfLines: number[];
}

/**
 * Общий контроллер перетаскивания любого сегмента выделенной связи (`TransitionEdge`
 * и `SchemeEdge`, #1378):
 * - строит невидимые хит-полосы на каждом сегменте ломаной с курсором `ew-resize`/`ns-resize`;
 * - магнитит координату к краям и центрам узлов + к соседним вершинам самой связи;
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

  const activePoints = dragPoints ?? points;
  const active = Boolean(selected && onWaypoints);
  const segments: EdgeSegment[] = active ? edgeSegments(activePoints) : [];

  /** Вычисляет примагниченную координату курсора по оси перетаскивания сегмента. */
  const snappedCoord = (event: React.PointerEvent, session: DragSession): number => {
    const p = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const axis = session.axis;
    const threshold = SEGMENT_SNAP_PX / (getZoom() || 1);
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
  };

  /** Возвращает pointer-обработчики для конкретного сегмента выделенной связи. */
  const handlersForSegment = (seg: EdgeSegment) => ({
    onPointerDown: (event: React.PointerEvent) => {
      if (event.button !== 0 || !onWaypoints) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      // Фиксируем исходную ломаную в момент старта перетаскивания, чтобы в `pointermove`
      // не накапливать лишние точки при расщеплении крайних сегментов.
      const basePoints = points;
      const selfLines = basePoints
        .filter((_, idx) => idx !== seg.index && idx !== seg.index + 1)
        .map((pt) => pt[seg.axis]);
      sessionRef.current = { basePoints, segIndex: seg.index, axis: seg.axis, selfLines };
      setDragPoints([...basePoints]);
    },
    onPointerMove: (event: React.PointerEvent) => {
      const session = sessionRef.current;
      if (!session) return;
      const coord = snappedCoord(event, session);
      setDragPoints(dragEdgeSegment(session.basePoints, session.segIndex, coord, sSide, dSide));
    },
    onPointerUp: (event: React.PointerEvent) => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (!session || !onWaypoints) {
        setDragPoints(null);
        return;
      }
      const coord = snappedCoord(event, session);
      const finalPoints = dragEdgeSegment(
        session.basePoints,
        session.segIndex,
        coord,
        sSide,
        dSide,
      );
      setDragPoints(null);
      const nextWaypoints = extractEdgeWaypoints(finalPoints);
      const prevWaypoints = extractEdgeWaypoints(session.basePoints);
      if (JSON.stringify(nextWaypoints) !== JSON.stringify(prevWaypoints)) {
        onWaypoints(nextWaypoints);
      }
    },
    onPointerCancel: () => {
      sessionRef.current = null;
      setDragPoints(null);
    },
    onDoubleClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      sessionRef.current = null;
      setDragPoints(null);
      onWaypoints?.(null);
    },
  });

  return { activePoints, segments, handlersForSegment };
}
