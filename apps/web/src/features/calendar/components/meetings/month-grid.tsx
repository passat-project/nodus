import { DndContext, DragOverlay } from '@dnd-kit/core';
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { CalendarControls, CalendarDay } from '../../lib/meeting-calendar.js';
import { laneEntries, type LaneMove } from '../../lib/meeting-lanes.js';
import { workdaysInterval } from '../../lib/meeting-layout.js';
import { MeetingChangeDialog } from '../planner/meeting-change-dialog.js';
import { AgendaChip } from './agenda-chip.js';
import { LaneItems } from './lane-items.js';
import { MonthDay } from './month-day.js';
import { useDayMove } from './use-day-move.js';
import { useMonthRange } from './use-month-range.js';

/** Высоты строки недели в rem: число дня (с переносом названия праздника в 2 строки), дорожка записи, «Ещё N». */
const DATE_ROW = 2.45;
const LANE_ROW = 1.375;
const MORE_ROW = 1.35;
const MIN_LANES = 3;

/**
 * Сколько дорожек помещается в неделе без прокрутки сетки. Меньше трёх не бывает:
 * на низком экране сетка прокручивается, а не прячет встречи.
 */
function useLaneLimit(scroll: RefObject<HTMLElement | null>, weeks: number) {
  const [limit, setLimit] = useState(MIN_LANES);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const height = node.clientHeight / rem;
      const week = (height - 2) / weeks;
      const fits = Math.floor((week - DATE_ROW - MORE_ROW - 0.05) / LANE_ROW);
      const next = Number.isFinite(fits) ? Math.max(MIN_LANES, fits) : MIN_LANES;
      setLimit((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [scroll, weeks]);
  return limit;
}

function MonthWeek({
  days,
  limit,
  calendar,
  select,
  move,
}: {
  days: CalendarDay[];
  limit: number;
  calendar: CalendarControls;
  select: ReturnType<typeof useMonthRange>;
  move: LaneMove | null;
}) {
  const entries = useMemo(() => laneEntries(days, move), [days, move]);
  const rows = `${DATE_ROW}rem repeat(${limit}, ${LANE_ROW}rem) minmax(${MORE_ROW}rem, 1fr)`;
  return (
    <div
      data-month-week
      className="col-span-7 grid grid-cols-7 md:grid-rows-(--week-rows)"
      style={{ '--week-rows': rows } as CSSProperties}
    >
      {days.map((day, index) => (
        <MonthDay
          key={day.date}
          day={day}
          index={index}
          calendar={calendar}
          select={select}
          busy={!!move}
        />
      ))}
      <LaneItems
        days={days}
        entries={entries}
        limit={limit}
        row={2}
        drag
        passive={select.active}
        className="hidden md:block"
      />
    </div>
  );
}

/**
 * «Месяц»: недели строками, встреча на несколько дней — одна полоса через дни недели.
 * Протяжка по пустым дням выделяет период для новой встречи, полосу своей встречи
 * можно перетащить на другой день.
 */
export function MonthGrid({ days, calendar }: { days: CalendarDay[]; calendar: CalendarControls }) {
  const select = useMonthRange(({ from, to }) => calendar.create(from, workdaysInterval(from, to)));
  const move = useDayMove();
  const scroll = useRef<HTMLDivElement>(null);
  const weeks = useMemo(
    () => Array.from({ length: days.length / 7 }, (_, week) => days.slice(week * 7, week * 7 + 7)),
    [days],
  );
  const limit = useLaneLimit(scroll, weeks.length);
  return (
    <DndContext {...move.dnd}>
      <div
        ref={scroll}
        className="min-h-0 flex-1 overflow-auto border-t border-border"
        data-meeting-month
        onClickCapture={(e) => {
          if (select.consumeClick()) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <div
          className={cn(
            'grid min-h-full grid-cols-7 md:min-w-[710px]',
            (select.range || move.dragged) && 'select-none',
          )}
          style={{
            gridTemplateRows: `2rem repeat(${weeks.length}, minmax(min(7rem, 16vw), 1fr))`,
          }}
        >
          {ui.common.weekdaysShort.map((day, idx) => (
            <div
              key={day}
              className={cn(
                'sticky top-0 z-20 flex items-center justify-center border-b border-border bg-card text-label font-medium',
                idx >= 5 ? 'text-danger' : 'text-muted-foreground',
              )}
            >
              {day}
            </div>
          ))}
          {weeks.map((week) => (
            <MonthWeek
              key={week[0]!.date}
              days={week}
              limit={limit}
              calendar={calendar}
              select={select}
              move={move.lanes}
            />
          ))}
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {move.dragged ? <AgendaChip item={move.dragged} state="overlay" /> : null}
      </DragOverlay>
      {move.change ? <MeetingChangeDialog change={move.change} onClose={move.clear} /> : null}
    </DndContext>
  );
}
