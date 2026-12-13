import {
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useMemo, useState } from 'react';
import { calendarDayNumber, type MeetingSummary } from '@nodus/contracts';

import type { CalendarDay } from '../../lib/meeting-calendar.js';
import { moveInDays, proposedInterval } from '../../lib/meeting-layout.js';
import type { MeetingChange } from './use-meeting-gesture.js';

/** Что тянут: встреча и день ячейки, из которой её взяли. */
export interface MoveSource {
  item: MeetingSummary;
  date: string;
}
interface Move extends MoveSource {
  over: string;
  dragging: boolean;
}

/**
 * Перенос встречи перетаскиванием в «Месяце». Пока чип едет за курсором, в дне под ним видно
 * место в очереди; после броска оно держится до ответа в окне подтверждения.
 */
export function useMonthMove(days: CalendarDay[]) {
  const [move, setMove] = useState<Move | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const shift = move ? calendarDayNumber(move.over) - calendarDayNumber(move.date) : 0;
  const shown = useMemo(
    () => (move && shift ? moveInDays(days, move.item, shift) : days),
    [days, move, shift],
  );
  const change: MeetingChange | null =
    move && !move.dragging
      ? {
          item: move.item,
          interval: proposedInterval({ mode: 'move', period: move.item }, shift, 0),
        }
      : null;
  return {
    days: shown,
    moving: move?.item ?? null,
    dragged: move?.dragging ? move.item : null,
    change,
    clear: () => setMove(null),
    dnd: {
      sensors,
      collisionDetection: pointerWithin,
      onDragStart: ({ active }: DragStartEvent) => {
        const source = active.data.current as MoveSource | undefined;
        if (source) setMove({ ...source, over: source.date, dragging: true });
      },
      onDragOver: ({ over }: DragOverEvent) => {
        if (over) setMove((prev) => (prev ? { ...prev, over: String(over.id) } : prev));
      },
      onDragEnd: () =>
        setMove((prev) => (prev && prev.over !== prev.date ? { ...prev, dragging: false } : null)),
      onDragCancel: () => setMove(null),
    },
  };
}
