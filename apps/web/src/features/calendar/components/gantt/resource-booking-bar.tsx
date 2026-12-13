import type { PointerEvent } from 'react';
import { Lock } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../../shared/lib/format.js';
import type { DragEdge } from '../../../../shared/ui/timeline/drag-math.js';
import { TimelineBarFrame } from '../../../../shared/ui/timeline/timeline-bar-frame.js';
import {
  RESOURCE_BAR_HEIGHT,
  resourceBarTop,
} from '../../../../shared/ui/timeline/timeline-geometry.js';
import { DAY_HOURS, hourOf, rawHourOf } from '../../../../shared/ui/timeline/timeline-hours.js';
import type { TimelineScale } from '../../../../shared/ui/timeline/timeline-scale.js';
import { formatBookingBarPeriod, type ResourceRowBar } from '../../lib/booking-timeline.js';
import { resourceToneOf } from '../../lib/resource-visual.js';

/**
 * Двухстрочная высокая полоса бронирования ресурса на диаграмме Ганта (#470):
 * - 1-я строка: название брони (или «Занято» при `detailsHidden`) + сотрудник;
 * - 2-я строка: дата и время бронирования (моноширинный `tabular-nums`).
 */
export function ResourceBookingBar({
  item,
  typeColor,
  resourceColor,
  dayCount,
  scale,
  dragging = false,
  onOpen,
  onDragStart,
}: {
  item: ResourceRowBar;
  typeColor: string;
  resourceColor: string | null;
  dayCount: number;
  scale: TimelineScale;
  dragging?: boolean;
  onOpen: (bookingId: string) => void;
  onDragStart?: (edge: DragEdge, event: PointerEvent<HTMLElement>) => void;
}) {
  const { booking, bar, lane, startTime, endTime } = item;
  const tone = resourceToneOf(resourceColor ?? typeColor);
  const isPending = booking.status === 'pending';
  const isReturned = booking.status === 'returned';
  const isHidden = booking.detailsHidden;

  const isDay = scale === 'day';
  const dayStart = isDay ? hourOf(startTime) : 0;
  const dayEnd = isDay ? (endTime ? hourOf(endTime) : DAY_HOURS) : DAY_HOURS;
  const dayClippedStart = isDay && rawHourOf(startTime) < 0;
  const dayClippedEnd = isDay && endTime !== null && rawHourOf(endTime) > DAY_HOURS;
  const clippedStart = bar.clippedStart || dayClippedStart;
  const clippedEnd = bar.clippedEnd || dayClippedEnd;
  const dayWidthPct = Math.max(
    2,
    ((Math.max(dayStart + 0.5, dayEnd) - dayStart) / DAY_HOURS) * 100,
  );
  const dayLeftPct = Math.min(100 - dayWidthPct, (dayStart / DAY_HOURS) * 100);

  const leftPct = isDay ? dayLeftPct : (bar.startIndex / dayCount) * 100;
  const widthPct = isDay ? dayWidthPct : ((bar.endIndex - bar.startIndex + 1) / dayCount) * 100;

  const titleText = isHidden
    ? ui.calendar.resources.hiddenBarTitle
    : (booking.title ?? ui.calendar.bookingCard.title);
  const holderShort = withoutPatronymic(booking.holder.displayName);
  const period = formatBookingBarPeriod(booking.startsAt, booking.endsAt);
  const fullTooltip = `${titleText} · ${holderShort} · ${period.full}`;

  return (
    <TimelineBarFrame
      leftPct={leftPct}
      widthPct={widthPct}
      lane={lane}
      topPx={resourceBarTop(lane)}
      heightPx={RESOURCE_BAR_HEIGHT}
      clippedStart={clippedStart}
      clippedEnd={clippedEnd}
      openEnded={bar.openEnded}
      dragging={dragging}
      canDragStart={Boolean(onDragStart) && !bar.clippedStart}
      canDragEnd={Boolean(onDragStart) && !bar.clippedEnd && !bar.openEnded}
      ariaLabel={fullTooltip}
      title={fullTooltip}
      dataAttr={{ 'data-resource-booking-bar': booking.id }}
      style={
        isHidden
          ? {
              backgroundImage:
                'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in oklab, var(--muted-foreground) 14%, transparent) 4px 8px)',
            }
          : undefined
      }
      className={cn(
        isHidden ? 'border-border bg-muted/60 text-muted-foreground' : tone.bar,
        isPending && 'border-dashed bg-transparent',
        isReturned && 'opacity-55',
      )}
      onClick={() => onOpen(booking.id)}
      onDragStart={onDragStart}
    >
      <div
        className={cn(
          'flex h-full min-w-0 flex-col justify-center gap-0.5 px-2',
          clippedStart && 'pl-3.5',
          clippedEnd && !bar.openEnded && 'pr-3.5',
        )}
      >
        <div className="flex min-w-0 items-center gap-1">
          {isHidden ? <Lock className="size-3 shrink-0 opacity-75" aria-hidden /> : null}
          <span className="min-w-0 truncate text-xs leading-tight font-medium">{titleText}</span>
          <span className="hidden shrink-0 text-[11px] leading-tight whitespace-nowrap opacity-85 @min-[9rem]:inline">
            {'· '}
            {holderShort}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-1 font-mono text-[11px] leading-tight tabular-nums opacity-75">
          <span className="hidden min-w-0 truncate @min-[10rem]:inline">{period.full}</span>
          <span className="min-w-0 truncate @min-[10rem]:hidden">{period.compact}</span>
        </div>
      </div>
    </TimelineBarFrame>
  );
}
