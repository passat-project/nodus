import { DndContext, DragOverlay } from '@dnd-kit/core';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { CalendarControls, CalendarDay } from '../../lib/meeting-calendar.js';
import { workdaysInterval } from '../../lib/meeting-layout.js';
import { MeetingChangeDialog } from '../planner/meeting-change-dialog.js';
import { AgendaChip } from './agenda-chip.js';
import { MonthDay } from './month-day.js';
import { useMonthMove } from './use-month-move.js';
import { useMonthRange } from './use-month-range.js';

export function MonthGrid({ days, calendar }: { days: CalendarDay[]; calendar: CalendarControls }) {
  const select = useMonthRange(({ from, to }) => calendar.create(from, workdaysInterval(from, to)));
  const move = useMonthMove(days);
  return (
    <DndContext {...move.dnd}>
      <div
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
            gridTemplateRows: `2rem repeat(${days.length / 7}, minmax(min(7rem, 16vw), 1fr))`,
          }}
        >
          {ui.common.weekdaysShort.map((day) => (
            <div
              key={day}
              className="sticky top-0 z-10 flex items-center justify-center border-b border-border bg-card text-label font-medium text-muted-foreground"
            >
              {day}
            </div>
          ))}
          {move.days.map((day, index) => (
            <MonthDay
              key={day.date}
              day={day}
              index={index}
              calendar={calendar}
              select={select}
              moving={move.moving}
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
