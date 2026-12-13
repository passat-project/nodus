import { CalendarClock } from 'lucide-react';
import {
  ui,
  type CreateMeetingBody,
  type MeetingAvailability,
  type MeetingInterval,
  type Resource,
  type UserRef,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { shortPersonName } from '../../../../shared/lib/format.js';
import {
  DAY_END_HOUR,
  DAY_START_HOUR,
  timeToMinutes,
} from '../../../../shared/ui/timeline/timeline-hours.js';
import { isoToMinskParts, minskDateTimeToIso } from '../../lib/booking-timeline.js';
import { eventTime } from '../../lib/meeting-calendar.js';

const t = ui.calendar.meetings;
const fmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
interface Lane {
  id: string;
  name: string;
  busy: MeetingInterval[];
  away?: MeetingInterval[];
}

export function AvailabilityStrip({
  draft,
  data,
  refreshing,
  names,
  catalog,
  onPick,
}: {
  draft: CreateMeetingBody;
  data: MeetingAvailability;
  refreshing: boolean;
  names: Map<string, UserRef>;
  catalog: Resource[];
  onPick: (period: MeetingInterval) => void;
}) {
  const start = isoToMinskParts(draft.startsAt);
  const end = isoToMinskParts(draft.endsAt);
  const first = draft.allDay
    ? DAY_START_HOUR
    : Math.min(DAY_START_HOUR, Math.floor(timeToMinutes(start.time) / 60));
  const last = draft.allDay
    ? DAY_END_HOUR
    : Math.max(
        DAY_END_HOUR,
        end.date === start.date ? Math.ceil(timeToMinutes(end.time) / 60) : 24,
      );
  const hours = last - first;
  const origin = Date.parse(minskDateTimeToIso(start.date, '00:00')) + first * 3_600_000;
  const pct = (at: string) =>
    Math.min(100, Math.max(0, (Date.parse(at) - origin) / (hours * 36_000)));
  const bar = ({ startsAt, endsAt }: MeetingInterval) => ({
    left: `${pct(startsAt)}%`,
    width: `${pct(endsAt) - pct(startsAt)}%`,
  });
  const lanes: Lane[] = data.users.map((person) => ({
    id: person.userId,
    name: shortPersonName(names.get(person.userId)?.displayName ?? t.deleted),
    busy: person.busy,
    away: person.absences,
  }));
  const resourceName = (id: string | null) => catalog.find((r) => r.id === id)?.name;
  const suggestions = data.suggestedSlots.slice(0, 3);
  const dates = [...new Set(suggestions.map((slot) => isoToMinskParts(slot.startsAt).date))];
  for (const resource of data.resources) {
    lanes.push({
      id: resource.resourceId,
      name: resourceName(resource.resourceId) ?? t.resources,
      busy: resource.busy,
    });
    if (resource.linked)
      lanes.push({
        id: `${resource.resourceId}:linked`,
        name: resourceName(resource.linked.resourceId) ?? t.anyFree,
        busy: resource.linked.busy,
      });
  }
  return (
    <section
      className="flex min-w-0 flex-col gap-1.5"
      data-meeting-availability
      aria-busy={refreshing}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NodeLabel label={t.availability} />
        <span className="text-xs font-medium tabular-nums text-primary">
          {fmt.format(new Date(start.date))} · {draft.allDay ? t.allDay : eventTime(draft)}
        </span>
      </div>
      <div className="min-w-0 rounded-lg bg-muted/50 px-2 py-1.5">
        <div className="grid grid-cols-[30%_1fr] items-center gap-x-2 gap-y-1">
          <div className="relative col-start-2 h-4 font-mono text-label-xs text-muted-foreground tabular-nums">
            {Array.from({ length: hours + 1 }, (_, i) => i)
              .filter((i) => i === hours || (i % (hours > 14 ? 4 : 2) === 0 && i < hours - 1))
              .map((i) => (
                <span
                  key={i}
                  className={cn(
                    'absolute',
                    i === hours ? '-translate-x-full' : i && '-translate-x-1/2',
                  )}
                  style={{ left: `${(100 * i) / hours}%` }}
                >
                  {String(first + i).padStart(2, '0')}
                </span>
              ))}
          </div>
          {lanes.map((lane) => {
            const conflict = [...lane.busy, ...(lane.away ?? [])].some(
              (b) => b.startsAt < draft.endsAt && b.endsAt > draft.startsAt,
            );
            return (
              <div className="contents" key={lane.id}>
                <span
                  className={cn(
                    'text-xs leading-tight break-words',
                    conflict && 'font-medium text-danger',
                  )}
                >
                  {lane.name}
                </span>
                <div
                  className="relative h-[1.2rem] overflow-hidden rounded bg-card"
                  aria-label={`${lane.name}: ${conflict ? t.busy : t.resourceFree}`}
                >
                  {Array.from({ length: hours - 1 }, (_, i) => (
                    <span
                      key={i}
                      className="absolute inset-y-0 border-l border-border/60"
                      style={{ left: `${((i + 1) * 100) / hours}%` }}
                    />
                  ))}
                  {lane.busy.map((period, i) => (
                    <span
                      key={i}
                      title={`${t.busy} · ${eventTime(period)}`}
                      className="absolute inset-y-0.5 rounded-sm bg-danger/40"
                      style={bar(period)}
                    />
                  ))}
                  {lane.away?.map((period, i) => (
                    <span
                      key={i}
                      className="absolute inset-y-0 bg-warning/15"
                      style={{
                        ...bar(period),
                        backgroundImage:
                          'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in srgb, var(--warning) 32%, transparent) 4px 6px)',
                      }}
                    />
                  ))}
                  <span
                    className="pointer-events-none absolute inset-y-0 border-x-2 border-primary bg-primary/15"
                    style={bar(draft)}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {!draft.allDay ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 inline-flex items-center gap-1.5 text-label font-medium">
            <CalendarClock className="size-[0.8rem] text-muted-foreground" />
            {t.windows}
          </span>
          {dates.map((date) => (
            <div key={date} className="flex flex-wrap items-center">
              {date !== start.date ? (
                <span className="mr-1 text-label text-muted-foreground">
                  {fmt.format(new Date(date))}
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
                    disabled={refreshing}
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
        </div>
      ) : null}
    </section>
  );
}
