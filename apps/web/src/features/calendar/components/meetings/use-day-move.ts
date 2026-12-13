import {
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useMemo, useState } from 'react';
import { calendarDayNumber, shiftCalendarDate, type MeetingSummary } from '@nodus/contracts';

import type { LaneMove } from '../../lib/meeting-lanes.js';
import { proposedInterval } from '../../lib/meeting-layout.js';
import type { MeetingChange } from './use-meeting-gesture.js';

/** Что тянут: встреча, первый день её полосы в строке и число дней полосы. */
export interface MoveSource {
  item: MeetingSummary;
  date: string;
  span: number;
}
interface Move {
  item: MeetingSummary;
  /** День, за который полосу взяли: сдвиг считается от него, а не от начала встречи. */
  date: string;
  over: string;
  dragging: boolean;
}

/** Шапка недели: день определяется только по горизонтали, курсор может уйти ниже шапки. */
export const dayColumnCollision: CollisionDetection = ({
  droppableContainers,
  droppableRects,
  pointerCoordinates,
}) => {
  if (!pointerCoordinates) return [];
  for (const { id } of droppableContainers) {
    const rect = droppableRects.get(id);
    if (rect && pointerCoordinates.x >= rect.left && pointerCoordinates.x < rect.right)
      return [{ id }];
  }
  return [];
};

function grabbedDay(event: Event | null | undefined, span: number) {
  if (span < 2 || !event || !('clientX' in event)) return 0;
  const chip = (event.target as Element | null)?.closest?.('[data-move-chip]');
  const rect = chip?.getBoundingClientRect();
  if (!rect?.width) return 0;
  const part = ((event.clientX as number) - rect.left) / rect.width;
  return Math.min(span - 1, Math.max(0, Math.floor(part * span)));
}

/**
 * Перенос встречи перетаскиванием на другой день: в «Месяце» и в шапке недели.
 * Встреча едет целиком, сколько бы дней она ни занимала; время начала и окончания сохраняется.
 * Пока полоса под курсором, на новом месте видно её место в очереди; после броска оно
 * держится до ответа в окне подтверждения.
 */
export function useDayMove(collisionDetection: CollisionDetection = pointerWithin) {
  const [move, setMove] = useState<Move | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const item = move?.item ?? null;
  const shift = move ? calendarDayNumber(move.over) - calendarDayNumber(move.date) : 0;
  const lanes = useMemo<LaneMove | null>(
    () =>
      item && {
        moving: item,
        incoming: shift
          ? { ...item, ...proposedInterval({ mode: 'move', period: item }, shift, 0) }
          : null,
      },
    [item, shift],
  );
  const target = lanes?.incoming;
  const change: MeetingChange | null =
    move && !move.dragging && target
      ? { item: move.item, interval: { startsAt: target.startsAt, endsAt: target.endsAt } }
      : null;
  return {
    lanes,
    moving: item,
    dragged: move?.dragging ? move.item : null,
    change,
    clear: () => setMove(null),
    dnd: {
      sensors,
      collisionDetection,
      onDragStart: ({ active, activatorEvent }: DragStartEvent) => {
        const source = active.data.current as MoveSource | undefined;
        if (!source) return;
        const date = shiftCalendarDate(source.date, grabbedDay(activatorEvent, source.span));
        setMove({ item: source.item, date, over: date, dragging: true });
      },
      onDragOver: ({ over }: DragOverEvent) => {
        setMove((prev) => {
          if (!prev) return prev;
          const date = over ? String(over.id) : prev.date;
          return prev.over !== date ? { ...prev, over: date } : prev;
        });
      },
      onDragEnd: ({ over }: DragEndEvent) =>
        setMove((prev) =>
          over && prev && prev.over !== prev.date ? { ...prev, dragging: false } : null,
        ),
      onDragCancel: () => setMove(null),
    },
  };
}
