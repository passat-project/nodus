import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { AbsencesPeriodPicker } from './absences-period-picker.js';

import {
  EMPLOYEE_COLUMN_CLASS,
  GRID_MIN_WIDTH_CLASS,
  GROUP_HEIGHT,
  HEADER_HEIGHT,
  STICKY_CELL_CLASS,
  TRACK_OFFSET_CLASS,
  rowHeight,
} from '../../../shared/ui/timeline/timeline-geometry.js';
import type { TimelineGroup } from '../lib/timeline-rows.js';
import type { Timeline } from '../../../shared/ui/timeline/timeline-scale.js';
import type { TimelineGesture } from '../../../shared/ui/timeline/use-timeline-gestures.js';
import type { VacationDays } from '../lib/vacation-days.js';
import { TimelineBackdrop } from '../../../shared/ui/timeline/timeline-backdrop.js';
import { TimelineHeader } from '../../../shared/ui/timeline/timeline-header.js';
import { TimelineRowView, type RowPreview, type TimelineRowHandlers } from './timeline-row.js';

/** Строки-заглушки на время первой загрузки (высота — как у строки графика). */
const SKELETON_ROWS = 8;
/** Как часто проверять смену текущего часа в представлении «День», мс. */
const HOUR_TICK_MS = 60_000;

/** Текущий час пользователя для подсветки колонки в масштабе «День» (#1171). */
function useCurrentHour(enabled: boolean): number {
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    if (!enabled) return;
    const sync = () => setHour(new Date().getHours());
    sync();
    const timer = window.setInterval(sync, HOUR_TICK_MS);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return hour;
}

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
  preview,
  handlers,
  isLoading,
  isFetching = false,
  isError,
  onRetry,
  hasActiveFilters = false,
  onResetFilters,
  currentHour,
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
  preview: (RowPreview & { userId: string }) | null;
  handlers: TimelineRowHandlers;
  isLoading: boolean;
  /** На экране старые данные, пока подгружается новый период (`keepPreviousData`). */
  isFetching?: boolean;
  isError: boolean;
  onRetry: () => void;
  /** Активны фильтры или поиск — в пустом состоянии предложить сброс. */
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
  /** Явный текущий час (для детерминированных тестов); по умолчанию — системное время. */
  currentHour?: number;
}) {
  const liveHour = useCurrentHour(timeline.scale === 'day' && currentHour === undefined);
  const activeHour = currentHour ?? liveHour;
  const empty = !isLoading && !isError && groups.length === 0;
  return (
    <div
      role="region"
      aria-label={ui.absences.gridLabel}
      data-absences-timeline
      className="relative min-h-0 flex-1 overflow-auto"
    >
      <div className={cn('relative flex min-h-full flex-col', GRID_MIN_WIDTH_CLASS)}>
        <div className="sticky top-0 z-30 flex bg-card">
          <div
            className={cn(
              EMPLOYEE_COLUMN_CLASS,
              STICKY_CELL_CLASS,
              'z-40 flex shrink-0 items-center gap-0.5 border-t border-r border-b border-border pr-2 pl-3',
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
            <AbsencesPeriodPicker
              scale={timeline.scale}
              anchor={anchor}
              label={periodLabel}
              onPick={onPickDate}
            />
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
            <TimelineHeader timeline={timeline} today={today} currentHour={activeHour} />
          </div>
        </div>

        <div
          className={cn(
            'relative flex flex-1 flex-col transition-opacity',
            isFetching && 'opacity-65',
          )}
        >
          {isError && groups.length > 0 ? (
            <div
              role="alert"
              className="sticky left-0 z-20 flex items-center gap-3 border-b border-danger/30 bg-danger/10 px-4 py-2 text-xs text-danger"
            >
              <span>{ui.absences.loadError}</span>
              <Button size="sm" variant="ghost" onClick={onRetry} className="h-6 px-2 text-xs">
                {ui.common.retry}
              </Button>
            </div>
          ) : null}
          {isLoading || groups.length > 0 ? (
            /* Сетка дней/часов, выходные и линия «сегодня» ограничены высотой
               реальных строк — ниже последнего сотрудника остаётся чистый фон
               карточки, как во всех таблицах портала (#1171). */
            <div className="relative" data-timeline-grid-body>
              <div className={cn('absolute inset-y-0 right-0', TRACK_OFFSET_CLASS)}>
                <TimelineBackdrop timeline={timeline} today={today} currentHour={activeHour} />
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
                        {/* Без `relative`: иначе tailwind-merge перезаписывает `sticky`
                            из `STICKY_CELL_CLASS` и название отдела уезжает со скроллом (#1171). */}
                        <div
                          className={cn(
                            STICKY_CELL_CLASS,
                            'flex max-w-full items-end pr-4 pb-1 pl-4 whitespace-nowrap',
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
                          vacation={
                            vacationByUser ? (vacationByUser.get(row.user.id) ?? null) : null
                          }
                          vacationPlan={vacationByUser !== null}
                          gesture={gesture?.rowId === row.user.id ? gesture : null}
                          preview={preview?.userId === row.user.id ? preview : null}
                          handlers={handlers}
                        />
                      ))}
                    </section>
                  ))}
            </div>
          ) : null}
          {empty ? (
            <Empty className="relative py-16">
              <EmptyTitle>{ui.absences.empty}</EmptyTitle>
              {hasActiveFilters && onResetFilters ? (
                <Button size="sm" variant="ghost" onClick={onResetFilters}>
                  {ui.absences.resetFilters}
                </Button>
              ) : null}
            </Empty>
          ) : null}
          {isError && groups.length === 0 ? (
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
