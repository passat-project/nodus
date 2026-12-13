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

import { applyDrag, type DragEdge } from '../../../../shared/ui/timeline/drag-math.js';
import { clipBar } from '../../../../shared/ui/timeline/timeline-bars.js';
import {
  BAR_HEIGHT,
  RESOURCE_COLUMN_CLASS,
  STICKY_CELL_CLASS,
  barTop,
  rowHeight,
} from '../../../../shared/ui/timeline/timeline-geometry.js';
import { DAY_SLOTS, applyTimeDrag } from '../../../../shared/ui/timeline/timeline-hours.js';
import type { Timeline } from '../../../../shared/ui/timeline/timeline-scale.js';
import type { TimelineGesture } from '../../../../shared/ui/timeline/use-timeline-gestures.js';
import {
  isSingleMinskDayBooking,
  type ResourceRowBar,
  type ResourceTimelineRow,
} from '../../lib/booking-timeline.js';
import { resourceToneOf } from '../../lib/resource-visual.js';
import { ResourceBookingBar } from './resource-booking-bar.js';
import { ResourceHoverCard } from './resource-hover-card.js';

/** Вычисляет предпросмотр полосы бронирования во время перетаскивания/растяжения (#470). */
function previewResourceBar(
  item: ResourceRowBar,
  gesture: TimelineGesture | null,
  timeline: Timeline,
  today: string,
): ResourceRowBar | null {
  if (gesture?.kind !== 'bar' || gesture.itemId !== item.booking.id) return item;
  if (gesture.unit === 'slot') {
    const time = gesture.settled
      ? {
          startTime: gesture.settled.startTime ?? item.startTime,
          endTime: gesture.settled.endTime ?? item.endTime,
        }
      : applyTimeDrag(
          { startTime: item.startTime, endTime: item.endTime },
          gesture.edge,
          gesture.delta,
        );
    return { ...item, startTime: time.startTime, endTime: time.endTime };
  }
  const period =
    gesture.settled ??
    applyDrag({ startDate: item.startDate, endDate: item.endDate }, gesture.edge, gesture.delta);
  const bar = clipBar(period, timeline, today);
  return bar ? { ...item, startDate: period.startDate, endDate: period.endDate, bar } : null;
}

/**
 * Однострочная строка ресурса на диаграмме Ганта (#470) — высота `rowHeight(laneCount)`
 * 1:1 как в `TimelineRowView` графика отсутствий: название + краткая характеристика в 1 строку,
 * полные характеристики (описание, ответственный, пул, статус ТО) — в `ResourceHoverCard`.
 */
export function ResourcesGanttRow({
  row,
  timeline,
  today,
  gesture,
  onOpenBooking,
  onEditResource,
  onCreateStart,
  onBarDragStart,
}: {
  row: ResourceTimelineRow;
  timeline: Timeline;
  today: string;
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
  const tone = resourceToneOf(resource.color ?? type.color);
  const selection = gesture?.kind === 'create' ? gesture : null;

  return (
    <div
      data-resource-row={resource.id}
      className="group/row relative flex border-b border-border/60"
      style={{ height: rowHeight(laneCount) }}
    >
      <div
        className={cn(
          RESOURCE_COLUMN_CLASS,
          STICKY_CELL_CLASS,
          'flex shrink-0 items-center gap-1.5 border-r border-border pr-2 pl-4',
        )}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 group-hover/row:bg-accent/40"
        />

        <ResourceHoverCard resource={resource} dotClassName={tone.dot}>
          <button
            type="button"
            onClick={resource.canManage ? () => onEditResource(resource) : undefined}
            className={cn(
              'relative flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring',
              resource.canManage ? 'cursor-pointer' : 'cursor-default',
            )}
          >
            <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} aria-hidden />
            <span
              className={cn(
                'truncate text-body-sm text-foreground',
                resource.subtitle ? 'max-w-[70%] shrink-0' : 'min-w-0 flex-1',
                resource.status === 'maintenance' && 'text-muted-foreground',
              )}
            >
              {resource.name}
            </span>
            {resource.subtitle ? (
              <span className="min-w-0 truncate text-label-sm text-muted-foreground">
                {resource.subtitle}
              </span>
            ) : null}
          </button>
        </ResourceHoverCard>

        {resource.status === 'maintenance' ? (
          <Wrench
            className="relative size-3.5 shrink-0 text-warning"
            aria-label={t.statusMaintenance}
          />
        ) : null}

        {resource.quantity > 1 ? (
          <span
            title={t.availableOf(resource.availableNow, resource.quantity)}
            className="relative ml-auto shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums"
          >
            {t.availableShort(resource.availableNow, resource.quantity)}
          </span>
        ) : null}

        {resource.canManage ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={ui.common.rowMenu}
                className="relative h-5 w-5 shrink-0 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-48">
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
          'relative min-w-0 flex-1 select-none group-hover/row:bg-accent/40',
          canDragCreate && 'cursor-cell',
        )}
      >
        {bars.map((rawItem) => {
          const item = previewResourceBar(rawItem, gesture, timeline, today);
          if (!item) return null;
          const canDragBar =
            item.booking.permissions.canEdit &&
            item.booking.endsAt !== null &&
            (timeline.scale !== 'day' ||
              isSingleMinskDayBooking(item.booking.startsAt, item.booking.endsAt));
          return (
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
                canDragBar
                  ? (edge, ev) => onBarDragStart(resource.id, item.booking.id, edge, ev)
                  : undefined
              }
            />
          );
        })}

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
