import { memo, useMemo, useRef, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  useReactFlow,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import type { FlowEdgeCurve, FlowPoint, TransitionDisplay } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { bezierEdgeGeometry } from './edge-bezier.js';
import { pointAt, projectT, roundedPath } from './edge-geometry.js';
import { resolveEdgePoints } from './edge-waypoints.js';
import { sideOfPosition } from './flow-handles.js';
import { useEdgeSegmentDrag } from './use-edge-segment-drag.js';

/** Данные ребра-кнопки: геометрия — от реальных точек подключения (React
 *  Flow), здесь только параметры разноса, ручные изломы и положение подписи. */
export interface TransitionEdgeData extends Record<string, unknown> {
  name: string;
  display: TransitionDisplay;
  /** Подпись вдоль стрелки: 0 — у источника, 1 — у цели. */
  labelT: number;
  /** Вылет из точки / глубина U-обхода (разнос вложенных обходов). */
  offset: number;
  /** Сдвиг излома (параллельные кнопки одной пары). */
  shift: number;
  /** Ручные промежуточные вершины ортогональной ломаной (#1378). */
  waypoints?: readonly FlowPoint[];
  /** Режим отображения линии: прямые углы (`orthogonal`) или плавная дуга Безье (`bezier`, #1389). */
  curve?: FlowEdgeCurve;
  /** Вариант оформления ребра: обычный переход или условная ветка старта (#1808 Р10). */
  variant?: 'transition' | 'start-branch';
  /** Компактный бейдж в чипе подписи (например, «Своя форма» на ветке старта). */
  badge?: string;
  /** Приглушение («Схема маршрута»: кнопка недоступна пользователю). */
  dim?: boolean;
  onSelect?: () => void;
  /** ПКМ по чипу подписи открывает то же меню режима отображения связи (#1389). */
  onContextMenu?: (event: React.MouseEvent) => void;
  /** Перетаскивание подписи (только редактор): t на отпускании. */
  onLabelT?: (t: number) => void;
  /** Свободный участок отодвинули (устаревший колбэк — сохраняем совместимость). */
  onBend?: (param: 'shift' | 'offset', value: number | null) => void;
  /** Ручные изломы обновлены перетаскиванием любого сегмента (`null` — авто, #1378). */
  onWaypoints?: (waypoints: FlowPoint[] | null) => void;
}

export type TransitionFlowEdge = Edge<TransitionEdgeData, 'transition'>;

const DRAG_THRESHOLD = 3;

function displayClasses(
  display: TransitionDisplay,
  variant?: 'transition' | 'start-branch',
): { line: string; label: string } {
  if (variant === 'start-branch') {
    return { line: 'flow-edge-start-branch', label: 'edge-label-start-branch' };
  }
  if (display === 'primary') return { line: 'flow-edge-primary', label: 'edge-label-primary' };
  if (display === 'menu') return { line: 'flow-edge-menu', label: 'edge-label-menu' };
  return { line: 'flow-edge-button', label: 'edge-label-button' };
}

/**
 * Ребро-кнопка холста: ортогональная линия с мягкими локтями между точками
 * подключения, стрелка у цели. Выделенная стрелка позволяет тянуть любой свой
 * сегмент поперёк его ориентации (`ew-resize`/`ns-resize`), включая удлинение
 * вылета от карточки и отвод прямой связи (#1378); двойной клик возвращает авто.
 * Подпись — чип на своей стрелке в доле `labelT` длины, тянется вдоль неё.
 */
export const TransitionEdge = memo(function TransitionEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  selected,
  data,
}: EdgeProps<TransitionFlowEdge>) {
  const name = data?.name ?? '';
  const display = data?.display ?? 'button';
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

  const classes = displayClasses(display, data?.variant);
  const curvePoints = bezier ? bezier.points : activePoints;
  const label = pointAt(curvePoints, dragT ?? data?.labelT ?? 0.5);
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
        className={cn(classes.line, selected && 'flow-edge-selected', data?.dim && 'opacity-40')}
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
      {name ? (
        <EdgeLabelRenderer>
          <button
            type="button"
            className={cn(
              'nodrag nopan edge-label pointer-events-auto',
              classes.label,
              selected && 'edge-label-selected',
              onLabelT && 'edge-label-editable cursor-grab active:cursor-grabbing',
            )}
            style={{
              transform: `translate(-50%, -50%) translate(${label.x}px, ${label.y}px)`,
              opacity: data?.dim ? 0.4 : 1,
            }}
            disabled={data?.onSelect === undefined}
            title={name}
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
            {name}
            {data?.badge ? <span className="edge-label-badge">{data.badge}</span> : null}
          </button>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});
