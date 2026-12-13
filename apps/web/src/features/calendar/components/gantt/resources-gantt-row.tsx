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
  RESOURCE_BAR_HEIGHT,
  RESOURCE_COLUMN_CLASS,
  STICKY_CELL_CLASS,
  resourceBarTop,
  resourceRowHeight,
} from '../../../../shared/ui/timeline/timeline-geometry.js';
import { DAY_SLOTS, applyTimeDrag } from '../../../../shared/ui/timeline/timeline-hours.js';
import type { Timeline } from '../../../../shared/ui/timeline/timeline-scale.js';
import type {
  GesturePeriod,
  TimelineGesture,
} from '../../../../shared/ui/timeline/use-timeline-gestures.js';
import {
  isSingleMinskDayBooking,
  type ResourceRowBar,
  type ResourceTimelineRow,
} from '../../lib/booking-timeline.js';
import { ResourceBookingBar } from './resource-booking-bar.js';

/** Предпросмотр переносимой полосы брони во время подтверждения или мутации. */
export interface BookingPreviewState extends GesturePeriod {
  resourceId: string;
  bookingId: string;
}

/** Вычисляет предпросмотр полосы бронирования во время drag или ожидания подтверждения (#470). */
function previewResourceBar(
  item: ResourceRowBar,
  gesture: TimelineGesture | null,
  preview: BookingPreviewState | null,
  timeline: Timeline,
  today: string,
): ResourceRowBar | null {
  if (gesture?.kind === 'bar' && gesture.itemId === item.booking.id) {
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

  if (preview && preview.bookingId === item.booking.id) {
    if (timeline.scale === 'day' && preview.startTime && preview.endTime) {
      return { ...item, startTime: preview.startTime, endTime: preview.endTime };
    }
    const bar = clipBar(preview, timeline, today);
    return bar ? { ...item, startDate: preview.startDate, endDate: preview.endDate, bar } : null;
  }

  return item;
}

/**
 * Двухстрочная строка ресурса на диаграмме Ганта (#470):
 * название + бейдж ТО на первой строке, краткие характеристики и пул на второй
 * (без лишнего всплывающего поп-апа и без цветовых кружочков).
 */
export function ResourcesGanttRow({
  row,
  timeline,
  today,
  gesture,
  preview,
  onOpenBooking,
  onEditResource,
  onCreateStart,
  onBarDragStart,
}: {
  row: ResourceTimelineRow;
  timeline: Timeline;
  today: string;
  gesture: TimelineGesture | null;
  preview: BookingPreviewState | null;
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
  const selection = gesture?.kind === 'create' ? gesture : null;

  return (
    <div
      data-resource-row={resource.id}
      className="group/row relative flex border-b border-border/60"
      style={{ height: resourceRowHeight(laneCount) }}
    >
      <div
        className={cn(
          RESOURCE_COLUMN_CLASS,
          STICKY_CELL_CLASS,
          'flex shrink-0 items-center justify-between gap-2 border-r border-border py-1 pr-2 pl-4',
        )}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 group-hover/row:bg-accent/40"
        />

        <button
          type="button"
          onClick={resource.canManage ? () => onEditResource(resource) : undefined}
          title={resource.subtitle ? `${resource.name} — ${resource.subtitle}` : resource.name}
          className={cn(
            'relative flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring',
            resource.canManage ? 'cursor-pointer' : 'cursor-default',
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                'min-w-0 truncate text-sm leading-tight font-medium text-foreground',
                resource.status === 'maintenance' && 'text-muted-foreground',
              )}
            >
              {resource.name}
            </span>
            {resource.status === 'maintenance' ? (
              <span
                aria-label={t.statusMaintenance}
                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/15 px-1.5 py-0.5 text-[11px] leading-none font-medium text-warning"
              >
                <Wrench className="size-3" />
                {t.statusMaintenanceShort}
              </span>
            ) : null}
          </div>
          {resource.subtitle || resource.quantity > 1 ? (
            <div className="flex min-w-0 items-center gap-2 text-xs leading-tight text-muted-foreground">
              {resource.subtitle ? (
                <span className="min-w-0 truncate">{resource.subtitle}</span>
              ) : null}
              {resource.quantity > 1 ? (
                <span
                  title={t.availableOf(resource.availableNow, resource.quantity)}
                  className="shrink-0 font-mono text-[11px] tabular-nums"
                >
                  {t.availableShort(resource.availableNow, resource.quantity)}
                </span>
              ) : null}
            </div>
          ) : null}
        </button>

        {resource.canManage ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={ui.common.rowMenu}
                className="relative shrink-0 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
              >
                <MoreHorizontal className="size-4" />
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
          const item = previewResourceBar(rawItem, gesture, preview, timeline, today);
          if (!item) return null;
          const canDragBar =
            item.booking.permissions.canEdit &&
            !item.booking.eventId &&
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
                    top: resourceBarTop(0),
                    height: RESOURCE_BAR_HEIGHT,
                  }
                : {
                    left: `${(Math.min(selection.fromIndex, selection.toIndex) / timeline.dayCount) * 100}%`,
                    width: `${((Math.abs(selection.toIndex - selection.fromIndex) + 1) / timeline.dayCount) * 100}%`,
                    top: resourceBarTop(0),
                    height: RESOURCE_BAR_HEIGHT,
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
