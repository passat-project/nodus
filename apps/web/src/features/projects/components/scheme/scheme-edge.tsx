import { memo, useMemo, useRef, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  useReactFlow,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import type { FlowEdgeCurve, FlowPoint, StageColor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { bezierEdgeGeometry } from '../../../../shared/flow/edge-bezier.js';
import { pointAt, projectT, roundedPath } from '../../../../shared/flow/edge-geometry.js';
import { resolveEdgePoints } from '../../../../shared/flow/edge-waypoints.js';
import { sideOfPosition } from '../../../../shared/flow/flow-handles.js';
import { ARROW_MARKER, ARROW_MARKER_SELECTED } from '../../../../shared/flow/flow-markers.js';
import { useEdgeSegmentDrag } from '../../../../shared/flow/use-edge-segment-drag.js';
import { stageTone } from '../../../../shared/ui/board/stage-tone.js';

/** Данные ребра схемы проекта («сама» — сплошная, «по кнопке» — пунктирная, #38 п.7–8). */
export interface SchemeEdgeData extends Record<string, unknown> {
  edgeId: string;
  mode: 'auto' | 'by_button';
  label: string;
  /** Цвет промежуточного статуса задачи, если связь привязана к конкретному статусу. */
  stageColor?: StageColor | null;
  enabled: boolean;
  fired: boolean;
  hasProblem: boolean;
  /** Положение подписи вдоль стрелки (0..1), как в `TransitionEdge`. */
  labelT?: number;
  /** Вылет из точки / глубина U-обхода (px холста), как в `TransitionEdge`. */
  offset?: number;
  /** Сдвиг свободного участка (px холста), как в `TransitionEdge`. */
  shift?: number;
  /** Ручные промежуточные вершины ортогональной ломаной (#1378). */
  waypoints?: readonly FlowPoint[];
  /** Режим отображения линии: прямые углы (`orthogonal`) или плавная дуга Безье (`bezier`, #1389). */
  curve?: FlowEdgeCurve;
  /** Выбор связи по клику на чип подписи. */
  onSelect?: () => void;
  /** ПКМ по чипу подписи открывает меню выбора режима отображения связи (#1389). */
  onContextMenu?: (event: React.MouseEvent) => void;
  /** Перетаскивание чипа подписи вдоль кривой (только редактор). */
  onLabelT?: (t: number) => void;
  /** Перетаскивание свободного участка излома (устаревший колбэк — совместимость). */
  onBend?: (param: 'shift' | 'offset', value: number | null) => void;
  /** Ручные изломы обновлены перетаскиванием любого сегмента (`null` — сброс в авто, #1378). */
  onWaypoints?: (waypoints: readonly FlowPoint[] | null) => void;
}

export type SchemeFlowEdge = Edge<SchemeEdgeData, 'scheme_edge'>;

const DRAG_THRESHOLD = 3;

/**
 * Ребро схемы проекта: полностью повторяет механику и стиль `TransitionEdge` —
 * ортогональная ломаная с мягкими локтями, перетаскивание любого сегмента во всех
 * направлениях с примагничиванием к узлам и сбросом по двойному клику (#1378),
 * перетаскивание чипа подписи вдоль связи и стабильный непрозрачный чип.
 */
export const SchemeEdge = memo(function SchemeEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<SchemeFlowEdge>) {
  const isByButton = data?.mode === 'by_button';
  const disabled = data?.enabled === false;
  const labelText = data?.label ?? '';
  const markerEnd = `url(#${selected ? ARROW_MARKER_SELECTED : ARROW_MARKER})`;
  const offset = data?.offset ?? 24;
  const shift = data?.shift ?? 0;
  const waypoints = data?.waypoints;
  const isBezier = data?.curve === 'bezier';
  const sSide = sideOfPosition(sourcePosition);
  const dSide = sideOfPosition(targetPosition);

  const basePoints = useMemo(
    () =>
      isBezier
        ? []
        : resolveEdgePoints({ x: sourceX, y: sourceY }, sSide, { x: targetX, y: targetY }, dSide, {
            offset,
            shift,
            waypoints,
          }),
    [isBezier, sourceX, sourceY, targetX, targetY, sSide, dSide, offset, shift, waypoints],
  );

  const bezier = useMemo(
    () =>
      isBezier
        ? bezierEdgeGeometry({ x: sourceX, y: sourceY }, sSide, { x: targetX, y: targetY }, dSide)
        : null,
    [isBezier, sourceX, sourceY, targetX, targetY, sSide, dSide],
  );

  const { activePoints, segments, handlersForSegment } = useEdgeSegmentDrag({
    points: basePoints,
    sSide,
    dSide,
    selected: isBezier ? false : selected,
    onWaypoints: data?.onWaypoints,
  });

  const { screenToFlowPosition } = useReactFlow();
  const [dragT, setDragT] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  const curvePoints = bezier ? bezier.points : activePoints;
  const labelPos = pointAt(curvePoints, dragT ?? data?.labelT ?? 0.5);
  const onLabelT = data?.onLabelT;
  const tAt = (event: React.PointerEvent) =>
    projectT(curvePoints, screenToFlowPosition({ x: event.clientX, y: event.clientY }));

  return (
    <>
      <BaseEdge
        id={id}
        path={bezier ? bezier.path : roundedPath(activePoints)}
        markerEnd={markerEnd}
        interactionWidth={18}
        className={cn(
          isByButton ? 'flow-edge-menu' : 'flow-edge-button',
          selected && 'flow-edge-selected',
          disabled && 'opacity-35',
        )}
        style={!selected && data?.hasProblem ? { stroke: 'var(--danger)' } : undefined}
      />
      {segments.map((seg) => (
        <path
          key={seg.index}
          className="flow-bend-hit nodrag nopan"
          style={{ cursor: seg.axis === 'x' ? 'ew-resize' : 'ns-resize' }}
          d={`M ${seg.a.x} ${seg.a.y} L ${seg.b.x} ${seg.b.y}`}
          {...handlersForSegment(seg)}
        >
          <title>{ui.automation.bendHint}</title>
        </path>
      ))}
      {labelText ? (
        <EdgeLabelRenderer>
          <button
            type="button"
            className={cn(
              'nodrag nopan edge-label pointer-events-auto inline-flex items-center gap-1.5',
              isByButton ? 'edge-label-menu' : 'edge-label-button',
              selected && 'edge-label-selected',
              onLabelT && 'edge-label-editable cursor-grab active:cursor-grabbing',
              data?.hasProblem && !selected && '!border-danger/70 !text-danger',
              disabled && 'opacity-45 line-through',
            )}
            style={{
              transform: `translate(-50%, -50%) translate(${labelPos.x}px, ${labelPos.y}px)`,
            }}
            disabled={data?.onSelect === undefined}
            title={labelText}
            onPointerDown={(event) => {
              if (!onLabelT || event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { x: event.clientX, y: event.clientY, moved: false };
            }}
            onPointerMove={(event) => {
              const state = drag.current;
              if (!state) return;
              if (
                !state.moved &&
                Math.hypot(event.clientX - state.x, event.clientY - state.y) < DRAG_THRESHOLD
              ) {
                return;
              }
              state.moved = true;
              setDragT(tAt(event));
            }}
            onPointerUp={(event) => {
              const state = drag.current;
              drag.current = null;
              if (!state?.moved || !onLabelT) return;
              suppressClick.current = true;
              onLabelT(tAt(event));
              setDragT(null);
            }}
            onPointerCancel={() => {
              drag.current = null;
              setDragT(null);
            }}
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              data?.onSelect?.();
            }}
            onContextMenu={(event) => {
              if (!data?.onContextMenu) return;
              event.preventDefault();
              event.stopPropagation();
              data.onContextMenu(event);
            }}
          >
            {data?.stageColor ? (
              <span
                aria-hidden
                className={cn('size-2 shrink-0 rounded-full', stageTone[data.stageColor].dot)}
              />
            ) : null}
            <span>{labelText}</span>
          </button>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});
