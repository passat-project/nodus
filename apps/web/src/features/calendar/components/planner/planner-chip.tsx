import { GripVertical } from 'lucide-react';
import type { PointerEvent } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { ChipEdge } from '../../lib/availability-scale.js';

const t = ui.calendar.meetings;
const chipTones = {
  primary: ['border-primary bg-primary/15 text-primary', 'bg-primary text-primary-foreground'],
  danger: ['border-danger bg-danger/15 text-danger', 'bg-danger text-danger-foreground'],
  warning: ['border-warning bg-warning/15 text-warning', 'bg-warning text-warning-foreground'],
} as const;

/** Чип времени встречи поверх строк шкалы: тянется целиком и за края, время подписано над ним. */
export function PlannerChip({
  bar,
  tone,
  label,
  active,
  start,
  nudge,
}: {
  bar: { left: string; width: string };
  tone: keyof typeof chipTones;
  label: string;
  active: boolean;
  /** Нет обработчика — встреча целыми днями, чип только показывает период. */
  start?: (event: PointerEvent<HTMLElement>, edge: ChipEdge) => void;
  nudge: (edge: ChipEdge, direction: -1 | 1) => void;
}) {
  const [band, pill] = chipTones[tone];
  const center = parseFloat(bar.left) + parseFloat(bar.width) / 2;
  const half = `${(label.length * 0.17 + 0.4).toFixed(2)}rem`;
  return (
    <>
      <div
        className={cn(
          'absolute inset-y-0 rounded-[5px] border',
          band,
          start && 'pointer-events-auto',
        )}
        style={bar}
        data-planner-chip
      >
        {start ? (
          <>
            <button
              type="button"
              aria-label={`${t.moveTime}: ${label}`}
              className={cn(
                'absolute inset-0 flex touch-none items-center justify-center rounded-[4px] outline-none focus-visible:ring-1 focus-visible:ring-ring',
                active ? 'cursor-grabbing' : 'cursor-grab',
              )}
              onPointerDown={(e) => start(e, 'move')}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                nudge(e.shiftKey ? 'end' : 'move', e.key === 'ArrowLeft' ? -1 : 1);
              }}
            >
              <GripVertical className="size-[0.6rem]" />
            </button>
            <span
              aria-hidden
              className="absolute inset-y-0 -left-1 w-2 cursor-ew-resize touch-none after:absolute after:inset-y-1 after:left-[3px] after:w-[3px] after:rounded-full after:bg-current"
              onPointerDown={(e) => start(e, 'start')}
            />
            <span
              aria-hidden
              className="absolute inset-y-0 -right-1 w-2 cursor-ew-resize touch-none after:absolute after:inset-y-1 after:right-[3px] after:w-[3px] after:rounded-full after:bg-current"
              onPointerDown={(e) => start(e, 'end')}
            />
          </>
        ) : null}
      </div>
      {start ? (
        <span
          className={cn(
            'pointer-events-none absolute bottom-full z-10 mb-0.5 -translate-x-1/2 rounded-md px-1.5 text-xs whitespace-nowrap tabular-nums transition-opacity',
            pill,
            active
              ? 'opacity-100'
              : 'opacity-0 group-hover/chip:opacity-100 group-focus-within/chip:opacity-100',
          )}
          style={{ left: `clamp(${half}, ${center}%, calc(100% - ${half}))` }}
        >
          {label}
        </span>
      ) : null}
    </>
  );
}
