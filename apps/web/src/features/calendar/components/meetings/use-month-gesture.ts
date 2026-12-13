import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { calendarDayNumber, shiftCalendarDate, type MeetingSummary } from '@nodus/contracts';

import { isoToMinskParts } from '../../lib/booking-timeline.js';
import { proposedInterval } from '../../lib/meeting-layout.js';
import type { MeetingChange } from './use-meeting-gesture.js';

export interface DayRange {
  from: string;
  to: string;
}
type Gesture = { anchor: string; head: string; moved: boolean; item?: MeetingSummary };

/** Выделение: дни между точкой нажатия и курсором; перенос: дни самой встречи на новом месте. */
function span({ anchor, head, item }: Gesture): DayRange {
  if (!item) return anchor <= head ? { from: anchor, to: head } : { from: head, to: anchor };
  const shift = calendarDayNumber(head) - calendarDayNumber(anchor);
  const last = new Date(Date.parse(item.endsAt) - 1).toISOString();
  return {
    from: shiftCalendarDate(isoToMinskParts(item.startsAt).date, shift),
    to: shiftCalendarDate(isoToMinskParts(last).date, shift),
  };
}

/**
 * Жесты представления «Месяц»: протяжка по пустым дням выделяет период для новой встречи,
 * протяжка самой встречи переносит её на другие даты с тем же временем. Клик жестом не считается.
 */
export function useMonthGesture(onSelect: (range: DayRange) => void) {
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [change, setChange] = useState<MeetingChange | null>(null);
  const live = useRef<Gesture | null>(null);
  const dispose = useRef<(() => void) | null>(null);
  const suppress = useRef(false);
  useEffect(() => () => dispose.current?.(), []);

  function start(event: PointerEvent<HTMLElement>, date: string, item?: MeetingSummary) {
    suppress.current = false;
    if (event.button !== 0 || event.pointerType === 'touch' || change) return;
    dispose.current?.();
    const controller = new AbortController();
    dispose.current = () => controller.abort();
    const options = { signal: controller.signal };
    const { pointerId } = event;
    live.current = { anchor: date, head: date, moved: false, item };
    function cancel() {
      controller.abort();
      live.current = null;
      setGesture(null);
    }
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return;
        const done = live.current;
        cancel();
        if (!done?.moved) return;
        suppress.current = true;
        if (!done.item) onSelect(span(done));
        else if (done.head !== done.anchor)
          setChange({
            item: done.item,
            interval: proposedInterval(
              { mode: 'move', period: done.item },
              calendarDayNumber(done.head) - calendarDayNumber(done.anchor),
              0,
            ),
          });
      },
      options,
    );
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') cancel();
      },
      options,
    );
    window.addEventListener('pointercancel', cancel, options);
    window.addEventListener('blur', cancel, options);
  }

  return {
    start,
    enter: (date: string) => {
      const current = live.current;
      if (!current || current.head === date) return;
      live.current = { ...current, head: date, moved: true };
      setGesture(live.current);
    },
    range: gesture ? span(gesture) : null,
    head: gesture?.head ?? null,
    moving: gesture?.item ?? null,
    change,
    clear: () => setChange(null),
    consumeClick: () => {
      const result = suppress.current;
      suppress.current = false;
      return result;
    },
  };
}
