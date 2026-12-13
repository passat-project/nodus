import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ui, type Resource } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import type { DragEdge } from '../../../../shared/ui/timeline/drag-math.js';
import { TimelineBackdrop } from '../../../../shared/ui/timeline/timeline-backdrop.js';
import {
  GRID_MIN_WIDTH_CLASS,
  GROUP_HEIGHT,
  HEADER_HEIGHT,
  RESOURCE_COLUMN_CLASS,
  RESOURCE_TRACK_OFFSET_CLASS,
  STICKY_CELL_CLASS,
  resourceRowHeight,
} from '../../../../shared/ui/timeline/timeline-geometry.js';
import { TimelineHeader } from '../../../../shared/ui/timeline/timeline-header.js';
import { TimelinePeriodPicker } from '../../../../shared/ui/timeline/timeline-period-picker.js';
import type { Timeline } from '../../../../shared/ui/timeline/timeline-scale.js';
import {
  useTimelineGestures,
  type GesturePeriod,
} from '../../../../shared/ui/timeline/use-timeline-gestures.js';
import type { ResourceTimelineGroup } from '../../lib/booking-timeline.js';
import { resourceIconOf } from '../../lib/resource-visual.js';
import { ResourcesGanttRow } from './resources-gantt-row.js';

/** Как часто проверять смену текущего часа в представлении «День», мс. */
const HOUR_TICK_MS = 60_000;

/** Текущий час для подсветки активной колонки в масштабе «День». */
function useCurrentHour(enabled: boolean): number | null {
  const [hour, setHour] = useState<number | null>(() => (enabled ? new Date().getHours() : null));
  useEffect(() => {
    if (!enabled) {
      setHour(null);
      return;
    }
    const sync = () => setHour(new Date().getHours());
    sync();
    const timer = window.setInterval(sync, HOUR_TICK_MS);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return hour;
}

/**
 * Диаграмма Ганта бронирований ресурсов (#470) поверх общего `shared/ui/timeline/` —
 * геометрия, угловая навигация с календарём (`TimelinePeriodPicker`), заголовки групп
 * и однострочные строки ресурсов выполнены 1:1 по эталону `AbsencesTimeline`.
 */
export function ResourcesGantt({
  groups,
  timeline,
  today,
  anchor,
  periodText,
  isLoading,
  isFetching,
  onPickDate,
  onShiftPeriod,
  onOpenBooking,
  onEditResource,
  onCreateRange,
  onBarDragCommit,
}: {
  groups: readonly ResourceTimelineGroup[];
  timeline: Timeline;
  today: string;
  anchor: string;
  periodText: string;
  isLoading: boolean;
  isFetching: boolean;
  onPickDate: (date: string) => void;
  onShiftPeriod: (dir: -1 | 1) => void;
  onOpenBooking: (bookingId: string) => void;
  onEditResource: (resource: Resource) => void;
  onCreateRange: (
    resourceId: string,
    startDate: string,
    endDate: string,
    time?: { startTime: string; endTime: string },
  ) => void;
  onBarDragCommit: (
    bookingId: string,
    edge: DragEdge,
    delta: number,
    unit: 'day' | 'slot',
  ) => GesturePeriod | null;
}) {
  const t = ui.calendar.resources;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const currentHour = useCurrentHour(timeline.scale === 'day');

  const gestures = useTimelineGestures({
    timeline,
    trackAttr: 'data-resource-track',
    onBarCommit: onBarDragCommit,
    onCreate: onCreateRange,
  });
  const { settle: settleGestures } = gestures;

  // Сбрасываем settled-предпросмотр жеста после прихода обновлённых броней с сервера/кэша.
  useEffect(() => {
    settleGestures();
  }, [groups, settleGestures]);

  const empty = !isLoading && groups.every((g) => g.rows.length === 0);

  return (
    <div
      role="region"
      aria-label={t.gridLabel}
      data-resources-gantt
      className="relative min-h-0 flex-1 overflow-auto"
    >
      <div className={cn('relative flex min-h-full flex-col', GRID_MIN_WIDTH_CLASS)}>
        <div className="sticky top-0 z-30 flex bg-card">
          <div
            className={cn(
              RESOURCE_COLUMN_CLASS,
              STICKY_CELL_CLASS,
              'z-40 flex shrink-0 items-center gap-0.5 border-t border-r border-b border-border pr-2 pl-3',
            )}
            style={{ height: HEADER_HEIGHT }}
          >
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t.prevPeriod}
              title={t.prevPeriod}
              onClick={() => onShiftPeriod(-1)}
            >
              <ChevronLeft />
            </Button>
            {/* Подпись периода открывает календарь/сетку месяцев/лет, как в графике отсутствий. */}
            <TimelinePeriodPicker
              scale={timeline.scale}
              anchor={anchor}
              label={periodText}
              onPick={onPickDate}
            />
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t.nextPeriod}
              title={t.nextPeriod}
              onClick={() => onShiftPeriod(1)}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="min-w-0 flex-1">
            <TimelineHeader timeline={timeline} today={today} currentHour={currentHour} />
          </div>
        </div>

        <div
          className={cn(
            'relative flex flex-1 flex-col transition-opacity',
            isFetching && 'opacity-65',
          )}
        >
          {isLoading ? (
            <div className="flex flex-col">
              {Array.from({ length: 8 }, (_, idx) => (
                <div
                  key={idx}
                  className="relative flex items-center border-b border-border/60 pl-4"
                  style={{ height: resourceRowHeight(1) }}
                >
                  <Skeleton className="h-3.5 w-40" />
                </div>
              ))}
            </div>
          ) : empty ? (
            <Empty className="py-16">
              <EmptyTitle>{t.emptyTitle}</EmptyTitle>
            </Empty>
          ) : (
            <div className="relative" data-timeline-grid-body>
              <div className={cn('absolute inset-y-0 right-0', RESOURCE_TRACK_OFFSET_CLASS)}>
                <TimelineBackdrop timeline={timeline} today={today} currentHour={currentHour} />
              </div>

              {groups.map((group) => {
                const isCollapsed = collapsed[group.type.id] === true;
                const GroupIcon = resourceIconOf(group.type.icon);
                return (
                  <section key={group.type.id} aria-label={group.type.name}>
                    <div
                      className="relative flex border-b border-border"
                      style={{ height: GROUP_HEIGHT }}
                    >
                      <div aria-hidden className="absolute inset-0 bg-card" />
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsed((prev) => ({
                            ...prev,
                            [group.type.id]: !prev[group.type.id],
                          }))
                        }
                        className={cn(
                          STICKY_CELL_CLASS,
                          'flex max-w-full items-end gap-1.5 pr-4 pb-1 pl-3 text-left whitespace-nowrap',
                        )}
                      >
                        {isCollapsed ? (
                          <ChevronRight className="mb-0.5 size-3.5 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="mb-0.5 size-3.5 text-muted-foreground" />
                        )}
                        <GroupIcon
                          className="mb-0.5 size-3.5 text-muted-foreground"
                          strokeWidth={1.75}
                        />
                        <NodeLabel label={group.type.name} count={group.rows.length} />
                      </button>
                    </div>

                    {!isCollapsed
                      ? group.rows.map((row) => (
                          <ResourcesGanttRow
                            key={row.resource.id}
                            row={row}
                            timeline={timeline}
                            today={today}
                            gesture={
                              gestures.gesture?.rowId === row.resource.id ? gestures.gesture : null
                            }
                            onOpenBooking={(id) => {
                              if (!gestures.consumeClick()) onOpenBooking(id);
                            }}
                            onEditResource={onEditResource}
                            onCreateStart={gestures.startCreate}
                            onBarDragStart={gestures.startBarDrag}
                          />
                        ))
                      : null}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
