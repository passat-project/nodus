import { Building2, Lock, Repeat2 } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { eventLabel, eventTime, eventTone, openMeeting } from '../../lib/meeting-calendar.js';
import type { TimeBlock } from '../../lib/meeting-layout.js';
import type { useMeetingGesture } from './use-meeting-gesture.js';

export function TimedMeeting({
  block,
  gesture,
  colleague,
}: {
  block: TimeBlock;
  gesture: ReturnType<typeof useMeetingGesture>;
  colleague?: string;
}) {
  const { item, column, columns, from, to } = block;
  const label =
    item.opaqueBusy && colleague ? ui.calendar.meetings.colleagueBusy(colleague) : eventLabel(item);
  const time = eventTime(item);
  const pending = !item.opaqueBusy && item.rsvpStatus === 'pending';
  const compact = to - from < 42;
  const Icon =
    item.opaqueBusy || item.visibility === 'private'
      ? Lock
      : item.isCompanyEvent
        ? Building2
        : item.repeating
          ? Repeat2
          : null;
  const title = [
    time,
    label,
    !item.opaqueBusy && item.locationLabel,
    pending && ui.calendar.meetings.rsvp.pending,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      data-timed-meeting={item.opaqueBusy ? 'busy' : item.id}
      disabled={item.opaqueBusy ? !item.canAdminCancel : item.id.startsWith('temp-')}
      style={{
        top: `calc(${from / 14.4}% + 1px)`,
        height: `max(20px, calc(${(to - from) / 14.4}% - 3px))`,
        left: `calc(${(column * 100) / columns}% + 3px)`,
        width: `calc(${100 / columns}% - 6px)`,
      }}
      className={cn(
        'group/item @container absolute z-10 flex min-w-0 flex-col overflow-hidden rounded-md border-l-[3px] px-1.5 text-left transition-colors select-none enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-primary/40',
        eventTone(item),
        pending && 'border border-dashed border-primary/75',
        !item.opaqueBusy && item.rsvpStatus === 'declined' && 'line-through opacity-75',
        compact ? 'justify-center' : 'gap-0.5 py-1',
      )}
      onPointerDown={(e) => {
        if (!item.opaqueBusy && item.canEdit)
          gesture.start(e, {
            mode: (e.target as HTMLElement).closest('[data-resize]') ? 'resize' : 'move',
            period: item,
          });
      }}
      onClick={() => openMeeting(item)}
    >
      {!compact ? (
        <span className="flex w-full items-center gap-1 text-label-xs font-medium tabular-nums opacity-80">
          <span className="whitespace-nowrap">
            {time.slice(0, 5)}
            <span className="hidden @min-[80px]:inline">{time.slice(5)}</span>
          </span>
          {Icon ? (
            <Icon aria-hidden className="ml-auto hidden size-3 shrink-0 @min-[102px]:block" />
          ) : null}
        </span>
      ) : null}
      <span
        className={cn(
          'w-full text-label leading-[1.2] font-semibold break-words',
          compact ? 'line-clamp-1 text-xs' : to - from >= 60 ? 'line-clamp-3' : 'line-clamp-2',
        )}
      >
        {compact ? (
          <span className="mr-1 hidden text-label-xs font-medium tabular-nums @min-[156px]:inline">
            {time.slice(0, 5)}
          </span>
        ) : null}
        {label}
      </span>
      {!item.opaqueBusy && item.locationLabel && to - from >= 72 ? (
        <span className="mt-0.5 line-clamp-1 w-full text-xs opacity-75">{item.locationLabel}</span>
      ) : null}
      {!item.opaqueBusy && item.canEdit ? (
        <span
          data-resize
          title={ui.calendar.meetings.resize}
          className="absolute inset-x-0 bottom-0 flex h-2 cursor-ns-resize items-end justify-center pb-0.5"
        >
          <span className="h-[2px] w-5 rounded bg-current opacity-0 group-hover/item:opacity-40" />
        </span>
      ) : null}
    </button>
  );
}
