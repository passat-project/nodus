import { MoreHorizontal, Wrench } from 'lucide-react';
import type { PointerEvent } from 'react';
import { ui, type Resource } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import type { DragEdge } from '../../../../shared/ui/timeline/drag-math.js';
import {
  BAR_HEIGHT,
  RESOURCE_COLUMN_CLASS,
  STICKY_CELL_CLASS,
  barTop,
  rowHeight,
} from '../../../../shared/ui/timeline/timeline-geometry.js';
import { DAY_SLOTS } from '../../../../shared/ui/timeline/timeline-hours.js';
import type { Timeline } from '../../../../shared/ui/timeline/timeline-scale.js';
import type { TimelineGesture } from '../../../../shared/ui/timeline/use-timeline-gestures.js';
import type { ResourceTimelineRow } from '../../lib/booking-timeline.js';
import { ResourceBookingBar } from './resource-booking-bar.js';

/** Одна строка ресурса на диаграмме Ганта (левая ячейка `w-64` + дорожка с полосами). */
export function ResourcesGanttRow({
  row,
  timeline,
  gesture,
  onOpenBooking,
  onEditResource,
  onCreateStart,
  onBarDragStart,
}: {
  row: ResourceTimelineRow;
  timeline: Timeline;
  gesture: TimelineGesture | null;
  onOpenBooking: (bookingId: string) => void;
  onEditResource: (resource: Resource) => void;
  onCreateStart: (resourceId: string, event: PointerEvent<HTMLElement>) => void;
  onBarDragStart: (
    resourceId: string,
    bookingId: string,
    edge: DragEdge,
    event: PointerEvent<HTMLElement>,
  ) => void;
}) {
  const t = ui.calendar.resources;
  const { resource, type, bars, laneCount } = row;
  const canDragCreate = resource.status === 'available' && type.viewer.canBook;
  const rowMinHeight = Math.max(rowHeight(laneCount), 44);
  const selection = gesture?.kind === 'create' ? gesture : null;

  return (
    <div
      data-resource-row={resource.id}
      className="group/row relative flex border-b border-border/60"
      style={{ height: rowMinHeight }}
    >
      <div
        className={cn(
          RESOURCE_COLUMN_CLASS,
          STICKY_CELL_CLASS,
          'flex shrink-0 items-center justify-between gap-2 border-r border-border py-1.5 pr-2 pl-4',
        )}
      >
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {resource.name}
            </span>
            {resource.status === 'maintenance' ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning">
                <Wrench className="size-3" />
                {t.statusMaintenanceShort}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {resource.subtitle ? (
              <span className="min-w-0 truncate">{resource.subtitle}</span>
            ) : null}
            {resource.quantity > 1 ? (
              <span className="shrink-0 font-mono text-[11px] tabular-nums">
                {t.availableOf(resource.availableNow, resource.quantity)}
              </span>
            ) : null}
          </div>
        </div>

        {resource.canManage ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={ui.common.rowMenu}
                className="shrink-0 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-44">
              <DropdownMenuItem onClick={() => onEditResource(resource)}>
                {t.editResource}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div
        data-resource-track
        onPointerDown={canDragCreate ? (e) => onCreateStart(resource.id, e) : undefined}
        className={cn(
          'relative min-w-0 flex-1 select-none group-hover/row:bg-accent/30',
          canDragCreate && 'cursor-cell',
        )}
      >
        {bars.map((item) => (
          <ResourceBookingBar
            key={item.booking.id}
            item={item}
            typeColor={type.color}
            resourceColor={resource.color}
            dayCount={timeline.dayCount}
            scale={timeline.scale}
            dragging={gesture?.kind === 'bar' && gesture.itemId === item.booking.id}
            onOpen={onOpenBooking}
            onDragStart={
              item.booking.permissions.canEdit && item.booking.endsAt !== null
                ? (edge, ev) => onBarDragStart(resource.id, item.booking.id, edge, ev)
                : undefined
            }
          />
        ))}

        {selection ? (
          <div
            aria-hidden
            data-resource-selection
            className="pointer-events-none absolute flex items-center justify-center overflow-hidden rounded-md border border-dashed border-ring bg-accent/70 px-1.5 font-mono text-xs tabular-nums"
            style={
              selection.fromSlot !== undefined && selection.toSlot !== undefined
                ? {
                    left: `${(Math.min(selection.fromSlot, selection.toSlot) / DAY_SLOTS) * 100}%`,
                    width: `${((Math.abs(selection.toSlot - selection.fromSlot) + 1) / DAY_SLOTS) * 100}%`,
                    top: barTop(0),
                    height: BAR_HEIGHT,
                  }
                : {
                    left: `${(Math.min(selection.fromIndex, selection.toIndex) / timeline.dayCount) * 100}%`,
                    width: `${((Math.abs(selection.toIndex - selection.fromIndex) + 1) / timeline.dayCount) * 100}%`,
                    top: barTop(0),
                    height: BAR_HEIGHT,
                  }
            }
          >
            {selection.startTime && selection.endTime
              ? `${selection.startTime}–${selection.endTime}`
              : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
