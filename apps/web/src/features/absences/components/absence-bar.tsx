import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  formatAbsencePeriodSteps,
  type AbsencePeriodSteps,
} from '../../../shared/absences/absence-text.js';
import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import type { DragEdge } from '../lib/drag-math.js';
import { BAR_HEIGHT, barTop } from '../lib/timeline-geometry.js';
import type { TimelineScale } from '../lib/timeline-scale.js';
import type { RowBar } from '../lib/timeline-rows.js';
import { DAY_HOURS, DAY_START_HOUR, hourOf } from '../lib/timeline-hours.js';

const HANDLE =
  'absolute inset-y-0 w-1.5 cursor-ew-resize opacity-0 transition-opacity group-hover/bar:opacity-100 group-focus-visible/bar:opacity-100 bg-current/30';

/** Сырое положение времени `HH:MM` относительно начала рабочего окна 08:00 (без клампа). */
function rawHourOf(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  return Number(hours) + Number(minutes) / 60 - DAY_START_HOUR;
}

/**
 * Адаптивная подпись периода внутри `@container`: чем шире полоса или фантом
 * протяжки, тем подробнее формат даты (`6` → `06.04` → `06.04–22.04` →
 * `6–22 апреля`, #1171). Пороги взяты с запасом под моноширинный шрифт и
 * внутренние отступы, чтобы первые три ступени никогда не обрезались в «…».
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
 * Полоса отсутствия на графике (#1097): тон и значок причины, подпись
 * «Отпуск · 10–24 декабря». Запланированный отпуск («по графику») — пунктирной
 * рамкой без заливки; край, уходящий за окно шкалы, — без скругления;
 * прошедшее приглушено. В режиме «График отпусков» причина очевидна, поэтому
 * иконка и слово «Отпуск» уступают место адаптивным датам (`20` → `20.04` →
 * `20.04–03.05` → полный диапазон). Клик или Enter открывает окно отсутствия;
 * у записи, которую можно править, полоса тянется мышью и двигается стрелками.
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
  /** Режим «График отпусков»: на графике только отпуска — показываем даты вместо пальмы/слова. */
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
  // Длинные названия («Командировка», «Гособязанности») требуют больше места,
  // чтобы не обрезаться до «Командир…» и не сталкиваться с датой (#1171).
  const longType = shortLabel.length > 7;
  const fullLabel = ui.absences.types[absence.type];
  const draggable = Boolean(onDragStart);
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

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!onNudge || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    if (event.shiftKey && (bar.clippedEnd || bar.openEnded)) return;
    event.preventDefault();
    onNudge(event.shiftKey ? 'end' : 'move', event.key === 'ArrowLeft' ? -1 : 1);
  }

  return (
    <button
      type="button"
      data-absence-bar={absence.id}
      onClick={() => onOpen(absence.id)}
      onKeyDown={onKeyDown}
      onPointerDown={draggable ? (event) => onDragStart?.('move', event) : undefined}
      aria-label={ui.absences.barLabel(employeeName, fullLabel, period)}
      aria-keyshortcuts={
        onNudge ? 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight' : undefined
      }
      title={`${fullLabel} · ${period}`}
      style={{
        ...(partialInDay
          ? {
              left: `${dayLeftPct}%`,
              width: `${dayWidthPct}%`,
            }
          : {
              left: `${(bar.startIndex / dayCount) * 100}%`,
              width: `${((bar.endIndex - bar.startIndex + 1) / dayCount) * 100}%`,
            }),
        top: barTop(lane),
        height: BAR_HEIGHT,
        // Открытый период (болезнь без даты выхода) не обрывается обрезком:
        // правый край тает — `min(14px, 40%)` сохраняет видимость узких полос в годе.
        ...(bar.openEnded && !bar.clippedEnd
          ? {
              maskImage: 'linear-gradient(to right, #000 calc(100% - min(14px, 40%)), transparent)',
            }
          : {}),
      }}
      className={cn(
        'group/bar @container absolute min-w-1 overflow-hidden border text-left text-xs transition-colors select-none',
        'focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none',
        absenceTone(absence.type).chip,
        planned ? 'border-dashed bg-transparent' : 'hover:border-input',
        clippedStart ? 'rounded-l-none border-l-0' : 'rounded-l-md',
        clippedEnd || bar.openEnded ? 'rounded-r-none border-r-0' : 'rounded-r-md',
        past && !dragging && 'opacity-60',
        draggable && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        dragging && 'z-10 border-ring',
      )}
    >
      {clippedStart ? (
        <ChevronLeft
          aria-hidden
          className="absolute top-1/2 left-0.5 size-3 -translate-y-1/2 opacity-70 @max-[1.75rem]:hidden"
          strokeWidth={2}
        />
      ) : null}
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
                ? '@min-[10.2rem]:@max-[15.2rem]:inline'
                : '@min-[7.5rem]:@max-[12.5rem]:inline',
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
      {/* Запись продолжается за краем окна (следующий месяц, год, до/после рабочего окна):
          шеврон говорит «дальше», а не «тут закончилось и обрезалось». */}
      {clippedEnd && !bar.openEnded ? (
        <ChevronRight
          aria-hidden
          className="absolute top-1/2 right-0.5 size-3 -translate-y-1/2 opacity-70 @max-[1.75rem]:hidden"
          strokeWidth={2}
        />
      ) : null}
      {draggable && !bar.clippedStart ? (
        <span
          aria-hidden
          className={cn(HANDLE, 'left-0')}
          onPointerDown={(event) => {
            event.stopPropagation();
            onDragStart?.('start', event);
          }}
        />
      ) : null}
      {draggable && !bar.clippedEnd && !bar.openEnded ? (
        <span
          aria-hidden
          className={cn(HANDLE, 'right-0')}
          onPointerDown={(event) => {
            event.stopPropagation();
            onDragStart?.('end', event);
          }}
        />
      ) : null}
    </button>
  );
}
