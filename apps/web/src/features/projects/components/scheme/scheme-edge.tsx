import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { cn } from '@nodus/ui/lib/utils';

import { ARROW_MARKER, ARROW_MARKER_SELECTED } from '../../../../shared/flow/flow-markers.js';

/** Данные ребра схемы проекта («сама» — сплошная, «по кнопке» — пунктирная, #38 п.7–8). */
export interface SchemeEdgeData extends Record<string, unknown> {
  edgeId: string;
  mode: 'auto' | 'by_button';
  label: string;
  enabled: boolean;
  fired: boolean;
  hasProblem: boolean;
}

export type SchemeFlowEdge = Edge<SchemeEdgeData, 'scheme_edge'>;

/**
 * Ребро схемы проекта: ортогональная кривая с нашим SVG-маркером `userSpaceOnUse`
 * (`ARROW_MARKER` / `ARROW_MARKER_SELECTED`) и непрозрачным чипом подписи.
 * Связь «сама» рисуется сплошной линией, связь «по кнопке» — пунктирной.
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
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 10,
  });

  const isByButton = data?.mode === 'by_button';
  const disabled = data?.enabled === false;
  const markerEnd = `url(#${selected ? ARROW_MARKER_SELECTED : ARROW_MARKER})`;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          stroke: selected
            ? 'var(--primary)'
            : data?.hasProblem
              ? 'var(--danger)'
              : 'var(--edge-solid)',
          strokeWidth: selected ? 2 : 1.5,
          strokeDasharray: isByButton ? '6 4' : undefined,
          opacity: disabled ? 0.35 : 1,
        }}
      />
      {data?.label ? (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
            }}
            className={cn(
              'nodrag nopan rounded-md border px-2 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap transition-colors',
              isByButton ? 'border-dashed' : 'border-solid',
              selected
                ? 'border-primary bg-primary text-primary-foreground'
                : data.hasProblem
                  ? 'border-danger/60 bg-card text-danger'
                  : 'border-border bg-card text-secondary-foreground',
              disabled && 'opacity-50 line-through',
            )}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});
