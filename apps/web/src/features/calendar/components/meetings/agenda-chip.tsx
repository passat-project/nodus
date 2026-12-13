import { useDraggable } from '@dnd-kit/core';
import { Lock, Repeat2 } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { MeetingItem, MeetingSummary } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { isoToMinskParts } from '../../lib/booking-timeline.js';
import {
  eventLabel,
  eventTime,
  eventTone,
  meetingKey,
  openMeeting,
} from '../../lib/meeting-calendar.js';
import type { MoveSource } from './use-month-move.js';

/** Вид чипа при переносе: след на прежнем месте, место в новой очереди, сам чип под курсором. */
export type ChipState = 'trace' | 'slot' | 'overlay';

export function AgendaChip({
  item,
  full = false,
  state,
  ...props
}: { item: MeetingItem; full?: boolean; state?: ChipState } & ComponentProps<'button'>) {
  const label = `${eventTime(item)} · ${eventLabel(item)}`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={item.opaqueBusy && !item.canAdminCancel}
      onClick={() => openMeeting(item)}
      {...props}
      className={cn(
        'flex min-h-5 w-full min-w-0 items-center gap-1 rounded-md border-l-2 px-1.5 py-0.5 text-left text-label transition-colors enabled:hover:bg-accent',
        eventTone(item),
        !item.opaqueBusy && item.rsvpStatus === 'pending' && 'border border-dashed',
        !item.opaqueBusy && item.rsvpStatus === 'declined' && 'line-through',
        state === 'trace' && 'opacity-40',
        state === 'slot' && 'border border-dashed border-primary bg-primary/15',
        state === 'overlay' &&
          'cursor-grabbing bg-card shadow-[0_0_12px_var(--glow)] ring-1 ring-primary/60 enabled:hover:bg-card',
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

/** Чип встречи в ячейке месяца, который можно взять и перенести на другой день. */
export function DraggableChip({
  item,
  date,
  state,
}: {
  item: MeetingSummary;
  date: string;
  state?: ChipState;
}) {
  const { attributes, listeners, setNodeRef } = useDraggable({
    id: `${meetingKey(item)}@${date}`,
    data: { item, date } satisfies MoveSource,
  });
  return <AgendaChip ref={setNodeRef} item={item} state={state} {...attributes} {...listeners} />;
}
