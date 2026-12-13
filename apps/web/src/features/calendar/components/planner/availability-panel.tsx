import { CalendarClock } from 'lucide-react';
import {
  ui,
  type CreateMeetingBody,
  type MeetingAvailability,
  type MeetingInterval,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { overlaps, type AvailabilityRow } from '../../lib/availability-rows.js';
import {
  availabilityScale,
  dragPeriod,
  periodCaption,
  placePeriod,
  scaleBar,
} from '../../lib/availability-scale.js';
import { isoToMinskParts } from '../../lib/booking-timeline.js';
import { eventTime } from '../../lib/meeting-calendar.js';
import { PlannerChip } from './planner-chip.js';
import { BUSY, CLASH, PlannerRow, hatch } from './planner-row.js';
import { useChipDrag } from './use-chip-drag.js';

const t = ui.calendar.meetings;
const day = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * Занятость на выбранное время: по строке на участника и ресурс, слева — только аватар или значок,
 * вся ширина отдана шкале. Чип встречи перетаскивается и растягивается с шагом в четверть часа.
 */
export function AvailabilityPanel({
  draft,
  rows,
  data,
  stale,
  failed,
  limited,
  retry,
  onPick,
  className,
}: {
  className?: string;
  draft: CreateMeetingBody;
  rows: AvailabilityRow[];
  data?: MeetingAvailability;
  stale: boolean;
  failed: boolean;
  /** Период корректный, но длиннее окна проверки занятости. */
  limited: boolean;
  retry: () => void;
  onPick: (period: MeetingInterval) => void;
}) {
  const valid = Date.parse(draft.startsAt) < Date.parse(draft.endsAt);
  const drag = useChipDrag(availabilityScale(draft), draft, onPick);
  const { scale } = drag;
  const band = valid ? scaleBar(scale, draft) : null;
  const clash = rows.some(
    (row) => (!scale.days || row.icon) && row.busy.some((b) => overlaps(b, draft)),
  );
  const away = rows.some((row) => row.away.some((a) => overlaps(a, draft)));
  const suggestions = data?.suggestedSlots.slice(0, 3) ?? [];
  const startDate = isoToMinskParts(draft.startsAt).date;
  const dates = [...new Set(suggestions.map((slot) => isoToMinskParts(slot.startsAt).date))];
  const pending = rows.filter((row) => row.approval).map((row) => row.name);
  return (
    <section
      className={cn(
        'flex min-w-0 shrink-0 flex-col gap-2.5 rounded-lg bg-muted/50 p-3 [--gutter:1.7rem] dark:bg-muted',
        className,
      )}
      data-meeting-availability
      aria-busy={stale}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NodeLabel label={t.availability} />
        {valid ? (
          <span className="text-xs font-medium tabular-nums text-primary">
            {periodCaption(draft)}
          </span>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-1" data-no-scrollbar>
        <div className="relative ml-(--gutter) h-5 font-mono text-label-xs text-muted-foreground tabular-nums">
          {scale.labels.map((label) => (
            <span
              key={label.at}
              className={cn(
                'absolute top-0',
                label.align === 'center' && '-translate-x-1/2',
                label.align === 'end' && '-translate-x-full',
              )}
              style={{ left: `${label.at}%` }}
            >
              {label.text}
            </span>
          ))}
        </div>
        <div className="relative flex flex-col gap-1.5">
          {rows.map((row) => (
            <PlannerRow
              key={row.key}
              row={row}
              scale={scale}
              draft={draft}
              loading={stale && !failed && !limited}
              place={(ratio) => onPick(placePeriod(scale, draft, ratio))}
            />
          ))}
          {band ? (
            <div
              className="group/chip pointer-events-none absolute -inset-y-0.5 right-0 left-(--gutter)"
              data-planner-track
            >
              <PlannerChip
                bar={band}
                tone={clash ? 'danger' : away ? 'warning' : 'primary'}
                label={scale.days ? periodCaption(draft) : eventTime(draft)}
                active={drag.active}
                start={scale.step ? drag.start : undefined}
                nudge={(edge, direction) =>
                  onPick(dragPeriod(scale, draft, edge, direction * (scale.step ?? 0)))
                }
              />
            </div>
          ) : null}
        </div>
      </div>
      <ul
        aria-label={t.legend}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
      >
        <li className="flex items-center gap-1.5">
          <span aria-hidden className={cn('h-[0.5rem] w-[0.9rem] rounded-[3px]', BUSY)} />
          {t.busy}
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden className={cn('h-[0.5rem] w-[0.9rem] rounded-[3px]', CLASH)} />
          {t.legendClash}
        </li>
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="h-[0.5rem] w-[0.9rem] rounded-[3px] bg-warning/20"
            style={hatch}
          />
          {t.legendAway}
        </li>
      </ul>
      <div className="flex min-h-8 flex-wrap items-center gap-1" aria-live="polite">
        {failed ? (
          <>
            <span className="text-sm text-danger">{t.checkError}</span>
            <Button type="button" variant="ghost" onClick={retry}>
              {t.retry}
            </Button>
          </>
        ) : limited ? (
          <span className="text-xs text-muted-foreground">{t.outOfRange}</span>
        ) : !data ? (
          <span className="text-xs text-muted-foreground">{valid ? t.checking : null}</span>
        ) : draft.allDay ? null : (
          <>
            <span className="mr-1 inline-flex items-center gap-1.5 text-label font-medium">
              <CalendarClock className="size-[0.8rem] text-muted-foreground" />
              {t.windows}
            </span>
            {dates.map((date) => (
              <div key={date} className="flex flex-wrap items-center">
                {date !== startDate ? (
                  <span className="mr-1 text-label text-muted-foreground">
                    {day.format(new Date(date))}
                  </span>
                ) : null}
                {suggestions
                  .filter((slot) => isoToMinskParts(slot.startsAt).date === date)
                  .map((slot) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      key={slot.startsAt}
                      className="px-1.5 text-primary tabular-nums"
                      disabled={stale}
                      onClick={() => onPick(slot)}
                    >
                      {eventTime(slot)}
                    </Button>
                  ))}
              </div>
            ))}
            {!suggestions.length ? (
              <span className="text-xs text-muted-foreground">{t.noWindows}</span>
            ) : null}
          </>
        )}
      </div>
      {pending.length ? (
        <p className="text-xs text-warning">{t.approvalFor(pending.join(', '))}</p>
      ) : null}
      {draft.resources.length && draft.recurrence ? (
        <p className="text-xs text-muted-foreground">{t.horizon}</p>
      ) : null}
    </section>
  );
}
