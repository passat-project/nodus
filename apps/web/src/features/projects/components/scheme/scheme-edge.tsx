import { memo, useMemo, useRef, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  useReactFlow,
  useStoreApi,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import type { StageColor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  edgeBend,
  orthogonalPoints,
  pointAt,
  projectT,
  roundedPath,
  segmentOnLine,
} from '../../../../shared/flow/edge-geometry.js';
import { sideOfPosition } from '../../../../shared/flow/flow-handles.js';
import { ARROW_MARKER, ARROW_MARKER_SELECTED } from '../../../../shared/flow/flow-markers.js';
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
  /** Выбор связи по клику на чип подписи. */
  onSelect?: () => void;
  /** Перетаскивание чипа подписи вдоль кривой (только редактор). */
  onLabelT?: (t: number) => void;
  /** Перетаскивание свободного участка излома (только редактор; `null` — сброс по двойному клику). */
  onBend?: (param: 'shift' | 'offset', value: number | null) => void;
}

export type SchemeFlowEdge = Edge<SchemeEdgeData, 'scheme_edge'>;

const DRAG_THRESHOLD = 3;
/** Экранный порог притяжения участка излома к краям и центрам узлов, px. */
const BEND_SNAP_PX = 6;

/**
 * Ребро схемы проекта: полностью повторяет механику и стиль `TransitionEdge` —
 * ортогональная ломаная с мягкими локтями, перетаскивание свободного участка
 * (с примагничиванием к узлам и сбросом по двойному клику), перетаскивание
 * чипа подписи вдоль связи и стабильный непрозрачный чип без прыжков ширины.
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

  const [bendDrag, setBendDrag] = useState<number | null>(null);
  const bendParam = useRef<'shift' | 'offset'>('shift');
  const offset =
    bendDrag !== null && bendParam.current === 'offset' ? bendDrag : (data?.offset ?? 24);
  const shift = bendDrag !== null && bendParam.current === 'shift' ? bendDrag : (data?.shift ?? 0);

  const { points, bend } = useMemo(() => {
    const ends = [
      { x: sourceX, y: sourceY },
      sideOfPosition(sourcePosition),
      { x: targetX, y: targetY },
      sideOfPosition(targetPosition),
    ] as const;
    return {
      points: orthogonalPoints(...ends, { offset, shift }),
      bend: edgeBend(...ends, { offset, shift }),
    };
  }, [sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, offset, shift]);

  const { screenToFlowPosition, getZoom } = useReactFlow();
  const storeApi = useStoreApi();
  const [dragT, setDragT] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  const labelPos = pointAt(points, dragT ?? data?.labelT ?? 0.5);
  const onLabelT = data?.onLabelT;
  const tAt = (event: React.PointerEvent) =>
    projectT(points, screenToFlowPosition({ x: event.clientX, y: event.clientY }));

  const onBend = data?.onBend;
  const bendActive = Boolean(selected && onBend && bend);
  const bendValue = bend?.param === 'offset' ? offset : shift;
  const bendSegment = bend ? segmentOnLine(points, bend.axis, bend.lineFor(bendValue)) : null;

  const bendValueAt = (event: React.PointerEvent): number => {
    const p = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const axis = bend!.axis;
    const threshold = BEND_SNAP_PX / (getZoom() || 1);
    let best: { line: number; d: number } | null = null;
    for (const node of storeApi.getState().nodeLookup.values()) {
      const pos = node.internals.positionAbsolute;
      const size = axis === 'x' ? (node.measured.width ?? 0) : (node.measured.height ?? 0);
      for (const line of [pos[axis], pos[axis] + size / 2, pos[axis] + size]) {
        const d = Math.abs(line - p[axis]);
        if (d <= threshold && (!best || d < best.d)) best = { line, d };
      }
    }
    return bend!.valueFor(best ? { ...p, [axis]: best.line } : p);
  };

  const bendHandlers = {
    onPointerDown: (event: React.PointerEvent) => {
      if (event.button !== 0 || !bend) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      bendParam.current = bend.param;
      setBendDrag(bendValue);
    },
    onPointerMove: (event: React.PointerEvent) => {
      if (bendDrag === null || !bend) return;
      setBendDrag(bendValueAt(event));
    },
    onPointerUp: (event: React.PointerEvent) => {
      if (bendDrag === null || !bend) return;
      const value = bendValueAt(event);
      setBendDrag(null);
      if (value !== (bend.param === 'offset' ? data?.offset : data?.shift)) {
        onBend?.(bend.param, value);
      }
    },
    onPointerCancel: () => setBendDrag(null),
    onDoubleClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      if (bend) onBend?.(bend.param, null);
    },
  };
  const bendCursor = bend?.axis === 'x' ? 'ew-resize' : 'ns-resize';

  return (
    <>
      <BaseEdge
        id={id}
        path={roundedPath(points)}
        markerEnd={markerEnd}
        interactionWidth={18}
        className={cn(
          isByButton ? 'flow-edge-menu' : 'flow-edge-button',
          selected && 'flow-edge-selected',
          disabled && 'opacity-35',
        )}
        style={!selected && data?.hasProblem ? { stroke: 'var(--danger)' } : undefined}
      />
      {bendActive && bendSegment ? (
        <path
          className="flow-bend-hit nodrag nopan"
          style={{ cursor: bendCursor }}
          d={`M ${bendSegment[0].x} ${bendSegment[0].y} L ${bendSegment[1].x} ${bendSegment[1].y}`}
          {...bendHandlers}
        >
          <title>{ui.automation.bendHint}</title>
        </path>
      ) : null}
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
