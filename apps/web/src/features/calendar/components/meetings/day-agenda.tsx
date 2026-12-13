import { Cake, Flag, Lock, Repeat2 } from 'lucide-react';
import type { PointerEvent } from 'react';
import { ui, type MeetingItem, type MeetingSummary } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import { isoToMinskParts } from '../../lib/booking-timeline.js';
import {
  eventLabel,
  eventTime,
  eventTone,
  meetingKey,
  openMeeting,
  type CalendarDay,
} from '../../lib/meeting-calendar.js';

const t = ui.calendar.meetings;

type Drag = (event: PointerEvent<HTMLElement>, item: MeetingSummary) => void;

function AgendaEvent({
  item,
  full,
  drag,
  dimmed,
}: {
  item: MeetingItem;
  full: boolean;
  drag?: Drag;
  dimmed?: boolean;
}) {
  const label = `${eventTime(item)} · ${eventLabel(item)}`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onPointerDown={(e) => {
        if (drag && !item.opaqueBusy && item.canEdit) drag(e, item);
      }}
      onClick={() => openMeeting(item)}
      disabled={item.opaqueBusy && !item.canAdminCancel}
      className={cn(
        'flex min-h-5 w-full min-w-0 items-center gap-1 rounded-md border-l-2 px-1.5 py-0.5 text-left text-label transition-colors enabled:hover:bg-accent',
        eventTone(item),
        !item.opaqueBusy && item.rsvpStatus === 'pending' && 'border border-dashed',
        !item.opaqueBusy && item.rsvpStatus === 'declined' && 'line-through',
        dimmed && 'opacity-40',
      )}
    >
      {!item.opaqueBusy && item.visibility === 'private' ? (
        <Lock className="size-3 shrink-0" />
      ) : !item.opaqueBusy && item.repeating ? (
        <Repeat2 className="size-3 shrink-0" />
      ) : null}
      {item.opaqueBusy || !item.allDay ? (
        <span className="shrink-0 font-mono text-label-xs tabular-nums">
          {isoToMinskParts(item.startsAt).time}
        </span>
      ) : null}
      <span className={cn('min-w-0', full ? 'break-words' : 'line-clamp-1')}>
        {eventLabel(item)}
      </span>
    </button>
  );
}

/** Единая шапка: крайний срок отмечается только в день дедлайна. */
export function DayAgenda({
  day,
  month = false,
  drag,
  moving,
}: {
  day: CalendarDay;
  month?: boolean;
  /** Месяц: встречу можно перетащить на другой день прямо из ячейки. */
  drag?: Drag;
  moving?: MeetingSummary | null;
}) {
  const events = day.events.filter((item) => month || (!item.opaqueBusy && item.allDay));
  const count = day.deadlines.length + day.birthdays.length + events.length;
  if (!count) return null;
  const limit = month ? 3 : 2;
  const entries = (full: boolean) => [
    ...day.birthdays.map(({ user }) => (
      <button
        key={user.id}
        type="button"
        className="flex w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-label hover:bg-accent"
        title={t.birthday(user.displayName)}
        aria-label={t.birthday(user.displayName)}
        onClick={() => openCardViaBridge({ kind: 'employee', id: user.id })}
      >
        <Cake className="size-[0.8rem] shrink-0 text-chart-4" />
        <span className={cn('min-w-0', full ? 'break-words' : 'line-clamp-1')}>
          {user.displayName}
        </span>
      </button>
    )),
    ...day.deadlines.map((task) => (
      <button
        key={task.id}
        type="button"
        className="flex w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-label hover:bg-accent"
        title={task.title}
        aria-label={`${t.deadline(task.number)}: ${task.title}`}
        onClick={() => openCardViaBridge({ kind: 'task', id: task.id })}
      >
        <Flag className="size-3 shrink-0 text-warning" />
        <span className="min-w-0 break-words tabular-nums">
          {full ? `${t.deadline(task.number)} · ${task.title}` : `№${task.number}`}
        </span>
      </button>
    )),
    ...events.map((item, i) => (
      <AgendaEvent
        key={`${meetingKey(item)}:${i}`}
        item={item}
        full={full}
        drag={full ? undefined : drag}
        dimmed={!!moving && meetingKey(item) === meetingKey(moving)}
      />
    )),
  ];
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-1 pb-1">
      {entries(false).slice(0, limit)}
      {count > limit ? (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="self-start rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {t.more(count - limit)}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-[min(19rem,90vw)] flex-col gap-1 overflow-y-auto p-2"
          >
            <p className="px-1.5 py-1 text-sm font-semibold">{periodLabel('day', day.date)}</p>
            {entries(true)}
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
