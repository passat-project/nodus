import { useDraggable } from '@dnd-kit/core';
import { Lock, Repeat2 } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { MeetingItem, MeetingSummary } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { isoToMinskParts } from '../../lib/booking-timeline.js';
import {
  eventLabel,
  eventPeriod,
  eventTone,
  meetingKey,
  openMeeting,
} from '../../lib/meeting-calendar.js';
import type { MoveSource } from './use-day-move.js';

/** Вид чипа при переносе: след на прежнем месте, место в новой очереди, сам чип под курсором. */
export type ChipState = 'trace' | 'slot' | 'overlay';

interface ChipProps {
  item: MeetingItem;
  /** Полный текст с переносом строк — в списке «Ещё N». */
  full?: boolean;
  state?: ChipState;
  /** Встреча началась до строки дней или продолжается после неё. */
  before?: boolean;
  after?: boolean;
  /** Продолжение рисуется срезанным краем. В одном дне срезать нечего: полоса во всю колонку. */
  joined?: boolean;
}

/** Встреча одной полосой: в ячейке дня или через несколько дней строки. */
export function AgendaChip({
  item,
  full = false,
  state,
  before = false,
  after = false,
  joined = true,
  ...props
}: ChipProps & ComponentProps<'button'>) {
  const label = `${eventPeriod(item)} · ${eventLabel(item)}`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={item.opaqueBusy ? !item.canAdminCancel : item.id.startsWith('temp-')}
      onClick={() => openMeeting(item)}
      {...props}
      className={cn(
        'flex w-full min-w-0 items-center gap-1 rounded-md border-l-2 px-1.5 text-left text-label transition-colors enabled:hover:bg-accent',
        full ? 'min-h-5 py-0.5' : 'h-5',
        eventTone(item),
        !item.opaqueBusy && item.rsvpStatus === 'pending' && 'border border-dashed',
        !item.opaqueBusy && item.rsvpStatus === 'declined' && 'line-through',
        before && joined && 'rounded-l-none border-l-0',
        after && joined && 'rounded-r-none',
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
      {!joined && (before || after) ? (
        // В одном дне соседних дней не видно: вместо времени начала — весь срок встречи.
        <span className="shrink-0 font-mono text-label-xs tabular-nums">{eventPeriod(item)}</span>
      ) : (item.opaqueBusy || !item.allDay) && !before ? (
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

/**
 * Полоса своей встречи, которую можно взять и перенести на другой день.
 * `date` — первый день полосы в строке, `span` — сколько дней строки она занимает.
 */
export function DraggableChip({
  item,
  date,
  span,
  ...chip
}: ChipProps & { item: MeetingSummary; date: string; span: number }) {
  const { attributes, listeners, setNodeRef } = useDraggable({
    id: `${meetingKey(item)}@${date}`,
    data: { item, date, span } satisfies MoveSource,
  });
  return (
    <AgendaChip
      ref={setNodeRef}
      item={item}
      data-move-chip=""
      {...chip}
      {...attributes}
      {...listeners}
    />
  );
}
