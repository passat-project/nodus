import { Cake, Flag } from 'lucide-react';
import { ui, type MeetingItem, type MeetingSummary } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import { meetingKey, type CalendarDay } from '../../lib/meeting-calendar.js';
import { AgendaChip, DraggableChip } from './agenda-chip.js';

const t = ui.calendar.meetings;

/** Единая шапка: крайний срок отмечается только в день дедлайна. */
export function DayAgenda({
  day,
  month = false,
  drag = false,
  moving,
}: {
  day: CalendarDay;
  month?: boolean;
  /** Месяц: свои встречи можно взять и перенести на другой день. */
  drag?: boolean;
  moving?: MeetingSummary | null;
}) {
  const events = day.events.filter((item) => month || (!item.opaqueBusy && item.allDay));
  const count = day.deadlines.length + day.birthdays.length + events.length;
  if (!count) return null;
  const limit = month ? 3 : 2;
  const movingKey = moving ? meetingKey(moving) : null;
  const chip = (item: MeetingItem, i: number, full: boolean) => {
    const state =
      item === day.incoming
        ? 'slot'
        : movingKey && meetingKey(item) === movingKey
          ? 'trace'
          : undefined;
    const key = `${meetingKey(item)}:${i}`;
    return drag && !full && !item.opaqueBusy && item.canEdit && !item.id.startsWith('temp-') ? (
      <DraggableChip key={key} item={item} date={day.date} state={state} />
    ) : (
      <AgendaChip key={key} item={item} full={full} state={state} />
    );
  };
  // Место переносимой встречи всегда на виду: окно из трёх строк сдвигается к нему вместе с соседом сверху.
  const slot = day.incoming
    ? day.birthdays.length + day.deadlines.length + events.indexOf(day.incoming)
    : -1;
  const first = slot < limit ? 0 : Math.min(slot - 1, count - limit);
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
    ...events.map((item, i) => chip(item, i, full)),
  ];
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-1 pb-1">
      {entries(false).slice(first, first + limit)}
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
