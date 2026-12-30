import { DndContext, DragOverlay } from '@dnd-kit/core';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ui, type MeetingInterval } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { minutesToTime, timeToMinutes } from '../../../../shared/ui/timeline/timeline-hours.js';
import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import { isoToMinskParts, minskDateTimeToIso } from '../../lib/booking-timeline.js';
import {
  eventTime,
  meetingKey,
  slotAt,
  type CalendarControls,
  type CalendarDay,
} from '../../lib/meeting-calendar.js';
import { timeBlocks } from '../../lib/meeting-layout.js';
import { MeetingChangeDialog } from '../planner/meeting-change-dialog.js';
import { AgendaChip } from './agenda-chip.js';
import { TimedMeeting } from './time-block.js';
import { TimeGridHead } from './time-grid-head.js';
import { dayColumnCollision, useDayMove } from './use-day-move.js';
import { useMeetingGesture } from './use-meeting-gesture.js';

const hours = Array.from({ length: 24 }, (_, hour) => hour);
const slots = Array.from({ length: 48 }, (_, i) => i * 30);
const t = ui.calendar.meetings;

function Preview({ date, interval }: { date: string; interval: MeetingInterval }) {
  const midnight = Date.parse(minskDateTimeToIso(date, '00:00'));
  const first = Math.max(0, (Date.parse(interval.startsAt) - midnight) / 60_000);
  const last = Math.min(1440, (Date.parse(interval.endsAt) - midnight) / 60_000);
  if (first >= last) return null;
  return (
    <div
      className="pointer-events-none absolute inset-x-0.5 z-20 flex min-h-5 justify-center rounded-md border border-primary bg-primary/20"
      style={{ top: `${first / 14.4}%`, height: `${(last - first) / 14.4}%` }}
    >
      <span className="self-start rounded-b-md bg-primary px-1.5 text-xs tabular-nums text-primary-foreground">
        {eventTime(interval)}
      </span>
    </div>
  );
}

/** Текущее время в Минске с паузой на фоновой вкладке (`document.hidden`). */
function useLiveMinskTime(active: boolean, fallback?: string): string {
  const [live, setLive] = useState(
    () => fallback ?? isoToMinskParts(new Date().toISOString()).time,
  );
  useEffect(() => {
    if (!active) return;
    const sync = () => {
      if (document.hidden) return;
      const next = isoToMinskParts(new Date().toISOString()).time;
      setLive((prev) => (prev === next ? prev : next));
    };
    const timer = window.setInterval(sync, 60_000);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [active]);
  return fallback ?? live;
}

export function TimeGrid({
  days,
  calendar,
  time: fixedTime,
}: {
  days: CalendarDay[];
  calendar: CalendarControls;
  /** Явное время (опционально, например для тестов); без него обновляется локально. */
  time?: string;
}) {
  const gesture = useMeetingGesture(calendar.create);
  const move = useDayMove(dayColumnCollision);
  const scroll = useRef<HTMLDivElement>(null);
  const axis = useRef<HTMLDivElement>(null);
  const gridTemplateColumns = `3.2rem repeat(${days.length}, minmax(0, 1fr))`;
  const todayIndex = days.findIndex((day) => day.date === calendar.today);
  const time = useLiveMinskTime(todayIndex >= 0 && fixedTime === undefined, fixedTime);
  const minute = timeToMinutes(time);
  const inWeek = days.length === 7;
  const firstMinute = useRef(minute);
  // Кэшируем подпись дня и раскладку блоков на день, чтобы drag-preview не пересчитывал их 336 раз.
  const preparedDays = useMemo(
    () =>
      days.map((day) => ({
        day,
        dayLabel: periodLabel('day', day.date),
        blocks: timeBlocks(day.date, day.events),
      })),
    [days],
  );
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const column = axis.current;
    if (!viewport || !column) return;
    const hour = column.clientHeight / 24;
    if (!hour) return;
    const visibleHours = (viewport.clientHeight - column.offsetTop) / hour;
    const firstHour =
      todayIndex < 0 ? 8 : Math.max(8, Math.ceil(firstMinute.current / 60 - visibleHours + 1.25));
    viewport.scrollTop = (firstHour - 0.25) * hour;
    if (inWeek && viewport.scrollWidth > viewport.clientWidth) {
      const dayWidth = (viewport.scrollWidth - column.clientWidth) / 7;
      viewport.scrollLeft = Math.max(0, todayIndex - 1) * dayWidth;
    }
  }, [inWeek, todayIndex]);

  return (
    <DndContext {...move.dnd} autoScroll={false}>
      <div
        ref={scroll}
        data-meeting-hours
        data-no-swipe
        className="@container/hours relative min-h-0 flex-1 overflow-auto overscroll-contain border-t border-border"
        onClickCapture={(e) => {
          if (gesture.consumeClick()) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <div
          className={cn(
            'relative min-h-full',
            inWeek && 'min-w-[710px] @max-[709px]/hours:min-w-[calc(3.2rem+(100cqw-3.2rem)*7/3)]',
          )}
        >
          <TimeGridHead
            days={days}
            calendar={calendar}
            gridTemplateColumns={gridTemplateColumns}
            move={move.lanes}
          />
          <div
            className="grid select-none"
            style={{ gridTemplateColumns, height: 'calc(24 * clamp(68px, 7.5vh, 92px))' }}
          >
            <div ref={axis} className="sticky left-0 z-20 bg-card">
              {hours.map((hour) => (
                <div
                  key={hour}
                  className="relative flex justify-end pr-2 font-mono text-label-xs tabular-nums text-muted-foreground"
                  style={{ height: `${100 / 24}%` }}
                >
                  <span
                    className={cn(
                      'absolute -top-1.5',
                      hour === 0 && 'top-0',
                      todayIndex >= 0 && Math.abs(hour * 60 - minute) < 15 && 'invisible',
                    )}
                  >
                    {minutesToTime(hour * 60)}
                  </span>
                </div>
              ))}
              {todayIndex >= 0 ? (
                <time
                  className="absolute right-1 -translate-y-1/2 rounded bg-card px-1 font-mono text-label-xs font-semibold tabular-nums text-danger"
                  style={{ top: `${minute / 14.4}%` }}
                >
                  {time}
                </time>
              ) : null}
            </div>
            {preparedDays.map(({ day, dayLabel, blocks }, dayIndex) => (
              <div
                key={day.date}
                className={cn(
                  'relative min-w-0 border-l border-border/75',
                  day.weekend && 'bg-danger/[0.035]',
                  day.date === calendar.today && 'bg-primary/[0.025]',
                )}
                data-meeting-track={day.date}
                data-day-index={dayIndex}
                data-day-count={days.length}
              >
                {slots.map((slotMinute) => (
                  <button
                    key={slotMinute}
                    type="button"
                    aria-label={t.newAt(`${dayLabel}, ${minutesToTime(slotMinute)}`)}
                    className={cn(
                      'block w-full focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
                      !gesture.preview && 'hover:bg-primary/[0.055]',
                      slotMinute % 60 === 0
                        ? 'border-t border-border/75'
                        : 'border-t border-dashed border-border/35',
                      slotMinute < 480 || slotMinute >= 1200 ? 'bg-muted/20' : '',
                    )}
                    style={{ height: `${100 / 48}%` }}
                    onPointerDown={(e) =>
                      gesture.start(e, { mode: 'create', date: day.date, minute: slotMinute })
                    }
                    onClick={() => calendar.create(day.date, slotAt(day.date, slotMinute))}
                  />
                ))}
                {blocks.map((block, index) => (
                  <TimedMeeting
                    key={`${meetingKey(block.item)}:${index}`}
                    block={block}
                    gesture={gesture}
                    colleague={calendar.colleague?.displayName}
                  />
                ))}
                {calendar.today === day.date ? (
                  <div
                    aria-label={t.now}
                    className="pointer-events-none absolute inset-x-0 z-20 h-[2px] bg-danger"
                    style={{ top: `${minute / 14.4}%` }}
                  >
                    <span className="absolute -top-[3px] -left-[1px] size-[8px] rounded-full bg-danger" />
                  </div>
                ) : null}
                {gesture.preview ? <Preview date={day.date} interval={gesture.preview} /> : null}
              </div>
            ))}
          </div>
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {move.dragged ? <AgendaChip item={move.dragged} state="overlay" /> : null}
      </DragOverlay>
      {gesture.change ? (
        <MeetingChangeDialog change={gesture.change} onClose={gesture.clear} />
      ) : null}
      {move.change ? <MeetingChangeDialog change={move.change} onClose={move.clear} /> : null}
    </DndContext>
  );
}
