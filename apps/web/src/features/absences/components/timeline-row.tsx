import { memo, type PointerEvent } from 'react';
import { shiftAbsenceDate, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';
import { formatAbsencePeriodSteps } from '../../../shared/absences/absence-text.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { applyDrag, type DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import { clipBar } from '../../../shared/ui/timeline/timeline-bars.js';
import {
  BAR_HEIGHT,
  EMPLOYEE_COLUMN_CLASS,
  STICKY_CELL_CLASS,
  barTop,
  rowHeight,
} from '../../../shared/ui/timeline/timeline-geometry.js';
import { DAY_SLOTS, applyTimeDrag } from '../../../shared/ui/timeline/timeline-hours.js';
import type { RowBar, TimelineRow } from '../lib/timeline-rows.js';
import type { Timeline } from '../../../shared/ui/timeline/timeline-scale.js';
import type {
  GesturePeriod,
  TimelineGesture,
} from '../../../shared/ui/timeline/use-timeline-gestures.js';
import type { VacationDays } from '../lib/vacation-days.js';
import { AbsenceBar, AdaptivePeriodLabel } from './absence-bar.js';

export type RowPreview = GesturePeriod & { absenceId: string };

export interface TimelineRowHandlers {
  onOpenAbsence: (absenceId: string) => void;
  onOpenEmployee: (userId: string, rect: DOMRect) => void;
  onBarDragStart: (
    userId: string,
    absenceId: string,
    edge: DragEdge,
    event: PointerEvent<HTMLElement>,
  ) => void;
  onBarNudge: (absenceId: string, edge: DragEdge, delta: -1 | 1) => void;
  onCreateStart: (userId: string, event: PointerEvent<HTMLElement>) => void;
}

/** Полоса во время перетаскивания: будущие даты/часы и их место на шкале. */
function previewBar(
  item: RowBar,
  gesture: TimelineGesture | null,
  timeline: Timeline,
  today: string,
  preview: RowPreview | null,
): RowBar | null {
  // Ожидающее подтверждение важнее жеста: таймер предпросмотра истекает, а
  // полоса должна стоять там, куда её сдвинули, пока не решат.
  if (preview && preview.absenceId === item.absence.id) {
    const period = { startDate: preview.startDate, endDate: preview.endDate };
    const timePatch =
      preview.startTime !== undefined || preview.endTime !== undefined
        ? {
            startTime: preview.startTime ?? null,
            endTime: preview.endTime ?? null,
          }
        : {};
    const bar = clipBar(period, timeline, today);
    return bar ? { ...item, absence: { ...item.absence, ...period, ...timePatch }, bar } : null;
  }
  if (gesture?.kind !== 'bar' || gesture.itemId !== item.absence.id) return item;
  // Отпущенная полоса держит конечные даты/время: данные могут уже прийти — второй
  // раз сдвиг не применяется.
  if (gesture.unit === 'slot') {
    const time = gesture.settled
      ? {
          startTime: gesture.settled.startTime ?? item.absence.startTime,
          endTime: gesture.settled.endTime ?? item.absence.endTime,
        }
      : applyTimeDrag(item.absence, gesture.edge, gesture.delta);
    return { ...item, absence: { ...item.absence, ...time } };
  }
  const period = gesture.settled ?? applyDrag(item.absence, gesture.edge, gesture.delta);
  const bar = clipBar(period, timeline, today);
  return bar ? { ...item, absence: { ...item.absence, ...period }, bar } : null;
}

/**
 * Строка графика (#1097): слева — сотрудник (клик открывает его карточку,
 * значок говорит, что сегодня его нет), справа — дорожки с полосами
 * отсутствий. По пустому месту дорожки можно провести мышью — выделенные дни
 * станут новым отсутствием (там, где зрителю разрешено добавлять). Строка
 * мемоизирована: жест перерисовывает только свою строку.
 */
export const TimelineRowView = memo(function TimelineRowView({
  row,
  timeline,
  today,
  canAdd,
  vacation,
  vacationPlan = false,
  gesture,
  preview,
  handlers,
}: {
  row: TimelineRow;
  timeline: Timeline;
  today: string;
  canAdd: boolean;
  /** Счётчик дней отпуска за год — режим «График отпусков». */
  vacation: VacationDays | null;
  /** Режим «График отпусков»: полосы показывают даты вместо иконки и слова «Отпуск». */
  vacationPlan?: boolean;
  /** Жест, относящийся к этой строке (иначе `null`). */
  gesture: TimelineGesture | null;
  /** Ожидающий подтверждения период: полоса держится здесь, пока не решат. */
  preview: RowPreview | null;
  handlers: TimelineRowHandlers;
}) {
  const { user } = row;
  const { dayCount } = timeline;
  const selection = gesture?.kind === 'create' ? gesture : null;
  return (
    <div
      data-absence-row={user.id}
      className="group/row relative flex border-b border-border/60"
      style={{ height: rowHeight(row.laneCount) }}
    >
      <div
        className={cn(
          EMPLOYEE_COLUMN_CLASS,
          STICKY_CELL_CLASS,
          'flex shrink-0 items-center gap-1.5 border-r border-border pr-2 pl-4',
        )}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 group-hover/row:bg-accent/40"
        />
        <button
          type="button"
          onClick={(event) =>
            handlers.onOpenEmployee(user.id, event.currentTarget.getBoundingClientRect())
          }
          title={user.displayName}
          className="relative flex min-w-0 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {/* Аватарка 16px: портрет узнаётся, но строку не растягивает. */}
          <PersonAvatar
            name={user.displayName}
            avatarUrl={user.avatarUrl}
            decorative
            title=""
            className="size-4 shrink-0"
          />
          <span
            className={cn(
              'min-w-0 truncate text-body-sm',
              user.status !== 'active' && 'text-muted-foreground',
            )}
          >
            {withoutPatronymic(user.displayName)}
          </span>
        </button>
        <UserDeactivatedBadge status={user.status} className="relative" />
        <AbsenceBadge userId={user.id} className="relative" />
        {/* Счётчик только там, где отпуск есть: «0/0» у всех подряд — шум. */}
        {vacation && vacation.planned > 0 ? (
          <span
            title={ui.absences.vacationDaysHint(vacation.planned, vacation.used)}
            className="relative ml-auto shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums"
          >
            {ui.absences.vacationDays(vacation.planned, vacation.used)}
          </span>
        ) : null}
      </div>
      <div
        data-absence-track
        onPointerDown={canAdd ? (event) => handlers.onCreateStart(user.id, event) : undefined}
        className={cn(
          'relative min-w-0 flex-1 select-none group-hover/row:bg-accent/40',
          canAdd && 'cursor-cell',
        )}
      >
        {row.bars.map((item) => {
          const shown = previewBar(item, gesture, timeline, today, preview);
          if (!shown) return null;
          const { id, canEdit } = item.absence;
          return (
            <AbsenceBar
              key={id}
              item={shown}
              dayCount={dayCount}
              today={today}
              scale={timeline.scale}
              vacationPlan={vacationPlan}
              employeeName={user.displayName}
              dragging={shown !== item}
              onOpen={handlers.onOpenAbsence}
              onDragStart={
                canEdit &&
                (timeline.scale !== 'day' || item.absence.endDate === item.absence.startDate)
                  ? (edge, event) => handlers.onBarDragStart(user.id, id, edge, event)
                  : undefined
              }
              onNudge={canEdit ? (edge, delta) => handlers.onBarNudge(id, edge, delta) : undefined}
            />
          );
        })}
        {selection ? (
          <div
            aria-hidden
            data-absence-selection
            className="@container pointer-events-none absolute flex items-center justify-center overflow-hidden rounded-md border border-dashed border-ring bg-accent/70 px-1.5 @max-[3rem]:px-0.5"
            style={
              selection.fromSlot !== undefined && selection.toSlot !== undefined
                ? {
                    left: `${(Math.min(selection.fromSlot, selection.toSlot) / DAY_SLOTS) * 100}%`,
                    width: `${((Math.abs(selection.toSlot - selection.fromSlot) + 1) / DAY_SLOTS) * 100}%`,
                    top: barTop(0),
                    height: BAR_HEIGHT,
                  }
                : {
                    left: `${(Math.min(selection.fromIndex, selection.toIndex) / dayCount) * 100}%`,
                    width: `${((Math.abs(selection.toIndex - selection.fromIndex) + 1) / dayCount) * 100}%`,
                    top: barTop(0),
                    height: BAR_HEIGHT,
                  }
            }
          >
            {/* Даты или часы в фантомной ячейке адаптируются под ширину чипа (#1171). */}
            {selection.startTime && selection.endTime ? (
              <>
                <span className="hidden font-mono text-label-sm font-medium whitespace-nowrap text-foreground tabular-nums @min-[3rem]:@max-[5.8rem]:inline">
                  {selection.startTime}
                </span>
                <span className="hidden font-mono text-label-sm font-medium whitespace-nowrap text-foreground tabular-nums @min-[5.8rem]:inline">
                  {`${selection.startTime}–${selection.endTime}`}
                </span>
              </>
            ) : (
              <AdaptivePeriodLabel
                steps={formatAbsencePeriodSteps(
                  shiftAbsenceDate(timeline.from, Math.min(selection.fromIndex, selection.toIndex)),
                  shiftAbsenceDate(timeline.from, Math.max(selection.fromIndex, selection.toIndex)),
                  today,
                )}
                className="font-mono text-label-sm font-medium text-foreground tabular-nums"
              />
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
});
