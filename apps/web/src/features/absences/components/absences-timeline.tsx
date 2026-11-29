import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { localDay } from '../../../shared/absences/absence-status-store.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';

import {
  EMPLOYEE_COLUMN_CLASS,
  GRID_MIN_WIDTH_CLASS,
  GROUP_HEIGHT,
  HEADER_HEIGHT,
  STICKY_CELL_CLASS,
  TRACK_OFFSET_CLASS,
  rowHeight,
} from '../lib/timeline-geometry.js';
import type { TimelineGroup } from '../lib/timeline-rows.js';
import type { Timeline } from '../lib/timeline-scale.js';
import type { TimelineGesture } from '../lib/use-timeline-gestures.js';
import type { VacationDays } from '../lib/vacation-days.js';
import { TimelineBackdrop } from './timeline-backdrop.js';
import { TimelineHeader } from './timeline-header.js';
import { TimelineRowView, type TimelineRowHandlers } from './timeline-row.js';

/** Строки-заглушки на время первой загрузки (высота — как у строки графика). */
const SKELETON_ROWS = 8;

/**
 * График отсутствий (#1097): слева — сотрудники по подразделениям, сверху —
 * даты, в строках — полосы отсутствий. Шапка шкалы и колонка сотрудников
 * липкие; период целиком вписан в ширину (узкое окно — горизонтальная
 * прокрутка). В угловой ячейке — листание периода. Выходные, границы месяцев
 * и линия «сегодня» — один фоновый слой под всеми строками.
 */
export function AbsencesTimeline({
  groups,
  timeline,
  today,
  periodLabel,
  anchor,
  onPickDate,
  onShiftPeriod,
  canAddFor,
  vacationByUser,
  gesture,
  handlers,
  isLoading,
  isError,
  onRetry,
}: {
  groups: readonly TimelineGroup[];
  timeline: Timeline;
  today: string;
  periodLabel: string;
  /** Опорная дата периода — её показывает календарь подписи. */
  anchor: string;
  /** Переход к любой дате: календарь в шапке вместо листания стрелками. */
  onPickDate: (date: string) => void;
  onShiftPeriod: (direction: -1 | 1) => void;
  canAddFor: (userId: string) => boolean;
  /** Дни отпуска по сотрудникам — только в режиме «График отпусков». */
  vacationByUser: ReadonlyMap<string, VacationDays> | null;
  gesture: TimelineGesture | null;
  handlers: TimelineRowHandlers;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
}) {
  const empty = !isLoading && !isError && groups.length === 0;
  return (
    <div
      role="region"
      aria-label={ui.absences.gridLabel}
      data-absences-timeline
      className="relative min-h-0 flex-1 overflow-auto"
    >
      <div className={cn('relative flex min-h-full flex-col', GRID_MIN_WIDTH_CLASS)}>
        <div className="sticky top-0 z-20 flex bg-card">
          <div
            className={cn(
              EMPLOYEE_COLUMN_CLASS,
              STICKY_CELL_CLASS,
              'z-30 flex shrink-0 items-center gap-0.5 border-t border-r border-b border-border pr-2 pl-3',
            )}
            style={{ height: HEADER_HEIGHT }}
          >
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={ui.absences.prevPeriod}
              title={ui.absences.prevPeriod}
              onClick={() => onShiftPeriod(-1)}
            >
              <ChevronLeft />
            </Button>
            {/* Подпись периода открывает календарь: прыжок к любой дате вместо
                листания стрелками. Масштаб — переключателем справа. */}
            <DateTimePicker
              value={new Date(`${anchor}T00:00:00`)}
              onChange={(date) => date && onPickDate(localDay(date))}
              ariaLabel={`${ui.absences.pickPeriod}: ${periodLabel}`}
              withTime={false}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1 py-0.5 text-sm font-medium transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span className="min-w-0 truncate">{periodLabel}</span>
                <CalendarDays
                  className="size-3.5 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              </button>
            </DateTimePicker>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={ui.absences.nextPeriod}
              title={ui.absences.nextPeriod}
              onClick={() => onShiftPeriod(1)}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="min-w-0 flex-1">
            <TimelineHeader timeline={timeline} today={today} />
          </div>
        </div>

        <div className="relative flex-1">
          <div className={cn('absolute inset-y-0 right-0', TRACK_OFFSET_CLASS)}>
            <TimelineBackdrop timeline={timeline} today={today} />
          </div>
          {isLoading
            ? Array.from({ length: SKELETON_ROWS }, (_, index) => (
                <div
                  key={index}
                  className="relative flex items-center border-b border-border/60 pl-4"
                  style={{ height: rowHeight(1) }}
                >
                  <Skeleton className="h-4 w-40" />
                </div>
              ))
            : groups.map((group) => (
                <section key={group.id} aria-label={group.name}>
                  <div
                    className="relative flex border-b border-border"
                    style={{ height: GROUP_HEIGHT }}
                  >
                    {/* Заголовок группы — непрозрачная полоса на всю ширину:
                        иначе сквозь него просвечивают полосы выходных. */}
                    <div aria-hidden className="absolute inset-0 bg-card" />
                    <div
                      className={cn(
                        STICKY_CELL_CLASS,
                        'relative flex max-w-full items-end pb-1 pl-4 whitespace-nowrap',
                      )}
                    >
                      <NodeLabel label={group.name} count={group.rows.length} />
                    </div>
                  </div>
                  {group.rows.map((row) => (
                    <TimelineRowView
                      key={row.user.id}
                      row={row}
                      timeline={timeline}
                      today={today}
                      canAdd={canAddFor(row.user.id)}
                      vacation={vacationByUser ? (vacationByUser.get(row.user.id) ?? null) : null}
                      gesture={gesture?.userId === row.user.id ? gesture : null}
                      handlers={handlers}
                    />
                  ))}
                </section>
              ))}
          {empty ? (
            <Empty className="relative py-16">
              <EmptyTitle>{ui.absences.empty}</EmptyTitle>
            </Empty>
          ) : null}
          {isError ? (
            <Empty className="relative py-16">
              <EmptyTitle>{ui.absences.loadError}</EmptyTitle>
              <Button size="sm" variant="ghost" onClick={onRetry}>
                {ui.common.retry}
              </Button>
            </Empty>
          ) : null}
        </div>
      </div>
    </div>
  );
}
