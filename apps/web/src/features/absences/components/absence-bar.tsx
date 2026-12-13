import type { PointerEvent } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  formatAbsencePeriodSteps,
  type AbsencePeriodSteps,
} from '../../../shared/absences/absence-text.js';
import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import type { DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import { TimelineBarFrame } from '../../../shared/ui/timeline/timeline-bar-frame.js';
import { DAY_HOURS, hourOf, rawHourOf } from '../../../shared/ui/timeline/timeline-hours.js';
import type { TimelineScale } from '../../../shared/ui/timeline/timeline-scale.js';
import type { RowBar } from '../lib/timeline-rows.js';

/**
 * Адаптивная подпись периода внутри `@container`: чем шире полоса или фантом
 * протяжки, тем подробнее формат даты (`6` → `06.04` → `06.04–22.04` → `6–22 апреля`).
 */
export function AdaptivePeriodLabel({
  steps,
  className,
}: {
  steps: AbsencePeriodSteps;
  className?: string;
}) {
  return (
    <>
      <span className={cn('hidden whitespace-nowrap @min-[0.8rem]:@max-[3rem]:inline', className)}>
        {steps.day}
      </span>
      <span className={cn('hidden whitespace-nowrap @min-[3rem]:@max-[5.8rem]:inline', className)}>
        {steps.shortStart}
      </span>
      <span
        className={cn('hidden whitespace-nowrap @min-[5.8rem]:@max-[11.5rem]:inline', className)}
      >
        {steps.compactRange}
      </span>
      <span className={cn('hidden min-w-0 truncate @min-[11.5rem]:inline', className)}>
        {steps.full}
      </span>
    </>
  );
}

/**
 * Полоса отсутствия на графике (#1097) поверх общей оболочки `TimelineBarFrame`:
 * тон и значок причины, адаптивная подпись периода, пунктир для плана отпусков.
 */
export function AbsenceBar({
  item,
  dayCount,
  today,
  scale,
  vacationPlan = false,
  employeeName,
  dragging = false,
  onOpen,
  onDragStart,
  onNudge,
}: {
  item: RowBar;
  dayCount: number;
  today: string;
  /** Дневной масштаб: полоса частичного дня встаёт по часам. */
  scale: TimelineScale;
  /** Режим «График отпусков»: на графике только отпуска — показываем даты вместо иконки. */
  vacationPlan?: boolean;
  employeeName: string;
  /** Полоса сейчас перетаскивается — показывает будущие даты. */
  dragging?: boolean;
  onOpen: (absenceId: string) => void;
  onDragStart?: (edge: DragEdge, event: PointerEvent<HTMLElement>) => void;
  onNudge?: (edge: DragEdge, delta: -1 | 1) => void;
}) {
  const { absence, bar, lane } = item;
  const Icon = ABSENCE_ICONS[absence.type];
  const planned = absence.status === 'planned';
  const past = absence.endDate !== null && absence.endDate < today;
  const periodSteps = formatAbsencePeriodSteps(absence.startDate, absence.endDate, today, absence);
  const period = periodSteps.full;
  const shortLabel = ui.absences.typesShort[absence.type];
  const longType = shortLabel.length > 7;
  const fullLabel = ui.absences.types[absence.type];
  const partialInDay = scale === 'day' && Boolean(absence.startTime && absence.endTime);
  const dayClippedStart =
    partialInDay && absence.startTime ? rawHourOf(absence.startTime) < 0 : false;
  const dayClippedEnd =
    partialInDay && absence.endTime ? rawHourOf(absence.endTime) > DAY_HOURS : false;
  const clippedStart = bar.clippedStart || dayClippedStart;
  const clippedEnd = bar.clippedEnd || dayClippedEnd;
  const dayStart = partialInDay && absence.startTime ? hourOf(absence.startTime) : 0;
  const dayEnd = partialInDay && absence.endTime ? hourOf(absence.endTime) : DAY_HOURS;
  const dayWidthPct = Math.max(1.5, ((dayEnd - dayStart) / DAY_HOURS) * 100);
  const dayLeftPct = Math.min(100 - dayWidthPct, (dayStart / DAY_HOURS) * 100);
  const leftPct = partialInDay ? dayLeftPct : (bar.startIndex / dayCount) * 100;
  const widthPct = partialInDay
    ? dayWidthPct
    : ((bar.endIndex - bar.startIndex + 1) / dayCount) * 100;

  return (
    <TimelineBarFrame
      leftPct={leftPct}
      widthPct={widthPct}
      lane={lane}
      clippedStart={clippedStart}
      clippedEnd={clippedEnd}
      openEnded={bar.openEnded}
      dragging={dragging}
      canDragStart={!bar.clippedStart}
      canDragEnd={!bar.clippedEnd && !bar.openEnded}
      ariaLabel={ui.absences.barLabel(employeeName, fullLabel, period)}
      title={`${fullLabel} · ${period}`}
      dataAttr={{ 'data-absence-bar': absence.id }}
      className={cn(
        absenceTone(absence.type).chip,
        planned ? 'border-dashed bg-transparent' : 'hover:border-input',
        past && !dragging && 'opacity-60',
      )}
      onClick={() => onOpen(absence.id)}
      onDragStart={onDragStart}
      onNudge={onNudge}
    >
      {vacationPlan ? (
        <span
          className={cn(
            'flex h-full min-w-0 items-center justify-center px-1.5 @max-[3rem]:px-0.5 @min-[5.8rem]:justify-start',
            clippedStart && 'pl-3.5',
            clippedEnd && !bar.openEnded && 'pr-3.5',
          )}
        >
          <AdaptivePeriodLabel
            steps={periodSteps}
            className="font-mono text-label-sm font-medium tabular-nums"
          />
        </span>
      ) : (
        <span
          className={cn(
            'flex h-full min-w-0 items-center gap-1.5 px-1.5',
            longType
              ? '@max-[6.8rem]:justify-center @max-[6.8rem]:px-0'
              : '@max-[4.5rem]:justify-center @max-[4.5rem]:px-0',
            clippedStart && 'pl-3.5',
            clippedEnd && !bar.openEnded && 'pr-3.5',
          )}
        >
          <Icon
            className="size-3.5 shrink-0 @max-[1.25rem]:hidden"
            strokeWidth={1.75}
            aria-hidden
          />
          <span
            className={cn(
              'hidden shrink-0 font-medium whitespace-nowrap',
              longType ? '@min-[6.8rem]:inline' : '@min-[4.5rem]:inline',
            )}
          >
            {shortLabel}
          </span>
          <span
            className={cn(
              'hidden shrink-0 font-mono text-label-sm whitespace-nowrap tabular-nums opacity-80',
              longType
                ? '@min-[11rem]:@max-[15.2rem]:inline'
                : '@min-[8.4rem]:@max-[12.5rem]:inline',
            )}
          >
            {periodSteps.compactRange}
          </span>
          <span
            className={cn(
              'hidden min-w-0 truncate font-mono text-label-sm tabular-nums opacity-80',
              longType ? '@min-[15.2rem]:inline' : '@min-[12.5rem]:inline',
            )}
          >
            {period}
          </span>
        </span>
      )}
    </TimelineBarFrame>
  );
}
