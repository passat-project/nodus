import { Crown } from 'lucide-react';
import { ui, type MeetingInterval } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDurationRu } from '../../../../shared/lib/duration-analysis.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { overlaps, type AvailabilityRow } from '../../lib/availability-rows.js';
import { dayLoads, scaleBar, type AvailabilityScale } from '../../lib/availability-scale.js';
import { eventTime } from '../../lib/meeting-calendar.js';

const t = ui.calendar.meetings;
const LONG_MS = 3 * 3_600_000;
export const BUSY = 'bg-foreground/30';
export const CLASH = 'bg-danger/80';
export const hatch = {
  backgroundImage:
    'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in oklab, var(--warning) 45%, transparent) 4px 6px)',
};

/** Строка шкалы: слева только аватар или значок ресурса, имя и состояние — в подсказке. */
export function PlannerRow({
  row,
  scale,
  draft,
  loading,
  place,
}: {
  row: AvailabilityRow;
  scale: AvailabilityScale;
  draft: MeetingInterval;
  /** Идёт проверка занятости: строка без данных мерцает, а не выглядит свободной. */
  loading: boolean;
  place: (ratio: number) => void;
}) {
  const Icon = row.icon;
  // На шкале по дням короткие встречи не рисуются: получасовая планёрка не делает день занятым.
  const blocks = scale.days
    ? row.busy.filter((b) => Date.parse(b.endsAt) - Date.parse(b.startsAt) >= LONG_MS)
    : row.busy;
  return (
    <div
      className="flex items-center"
      title={[row.name, row.status].filter(Boolean).join(' · ')}
      data-availability-row
    >
      <div className="flex w-(--gutter) shrink-0 items-center">
        {Icon ? (
          <span className="flex size-[1.1rem] items-center justify-center rounded-[5px] bg-foreground/[0.07] text-muted-foreground">
            <Icon className="size-[0.6rem]" />
          </span>
        ) : (
          <span className="relative flex">
            <PersonAvatar
              name={row.name}
              avatarUrl={row.avatarUrl}
              decorative
              title=""
              className="size-[1.1rem]"
              fallbackClass="text-[9px]"
            />
            {row.organizer ? (
              <Crown
                aria-hidden
                className="absolute -top-[0.3rem] -right-[0.25rem] size-[0.5rem] fill-warning text-warning"
              />
            ) : null}
          </span>
        )}
      </div>
      <div
        className={cn(
          'relative h-[0.9rem] min-w-0 flex-1 overflow-hidden rounded-[4px] bg-foreground/[0.07]',
          scale.step && !scale.days && 'cursor-pointer',
          loading && !row.known && 'animate-pulse',
        )}
        onClick={(e) => {
          const { left, width } = e.currentTarget.getBoundingClientRect();
          if (scale.step && !scale.days && width) place((e.clientX - left) / width);
        }}
      >
        {row.away.map((period, i) => {
          const bar = scaleBar(scale, period);
          return bar ? (
            <span
              key={`away-${i}`}
              className="absolute inset-y-0 bg-warning/20"
              style={{ ...bar, ...hatch }}
            />
          ) : null;
        })}
        {blocks.map((period, i) => {
          const bar = scaleBar(scale, period);
          return bar ? (
            <span
              key={i}
              title={`${t.busy} · ${eventTime(period)}`}
              className={cn(
                'absolute inset-y-0',
                !scale.days && overlaps(period, draft) ? CLASH : BUSY,
              )}
              style={bar}
            />
          ) : null;
        })}
        {Icon
          ? dayLoads(scale, row.busy, draft)
              .filter((load) => load.clash)
              .map((load) => (
                <span
                  key={`day-${load.index}`}
                  title={t.busyOn(load.date, formatDurationRu(load.minutes))}
                  className={cn('absolute inset-y-0', CLASH)}
                  style={{
                    left: `${(load.index * 100) / scale.days}%`,
                    width: `${100 / scale.days}%`,
                  }}
                />
              ))
          : null}
        {scale.lines.map((at) => (
          <span
            key={at}
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-px bg-card"
            style={{ left: `${at}%` }}
          />
        ))}
      </div>
      <span className="sr-only">{row.name}</span>
      {row.status ? <span className="sr-only">{row.status}</span> : null}
    </div>
  );
}
