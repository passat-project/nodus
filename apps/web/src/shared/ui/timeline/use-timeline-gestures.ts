import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { shiftCalendarDate } from '@nodus/contracts';

import { useWindowPointerDrag } from '../use-window-pointer-drag.js';
import { dayDelta, type DragEdge } from './drag-math.js';
import { DAY_SLOTS, slotToTime } from './timeline-hours.js';
import type { Timeline } from './timeline-scale.js';

/** Итоговый период после завершения жеста перетаскивания. */
export interface GesturePeriod {
  startDate: string;
  endDate: string | null;
  startTime?: string | null;
  endTime?: string | null;
}

/** Жест на таймлайне: перетаскивание полосы либо выделение дней/часов под новую запись. */
export type TimelineGesture =
  | {
      kind: 'bar';
      rowId: string;
      itemId: string;
      edge: DragEdge;
      /** Единица смещения: календарные дни или 30-минутные слоты в представлении «День». */
      unit: 'day' | 'slot';
      delta: number;
      /** Жест отпущен и отправлен: полоса держит новые даты/время, пока не придут данные. */
      settled?: GesturePeriod;
    }
  | {
      kind: 'create';
      rowId: string;
      fromIndex: number;
      toIndex: number;
      /** В представлении «День» протяжка выбирает 30-минутные слоты окна 08:00–20:00. */
      fromSlot?: number;
      toSlot?: number;
      startTime?: string;
      endTime?: string;
    };

/** Смещение в px, с которого нажатие считается перетаскиванием, а не кликом. */
const CLICK_SLOP_PX = 4;
/** Страховочный таймаут (мс) ожидания обновления кэша после отпускания полосы. */
const SETTLE_TIMEOUT_MS = 1_500;

/**
 * Универсальный контроллер жестов таймлайна (#1097, #470):
 * - перетаскивание полосы целиком или за левый/правый край;
 * - протяжка по пустому месту дорожки для создания новой записи.
 * Работает только с мышью и пером; на таче жест отдан прокрутке.
 */
export function useTimelineGestures({
  timeline,
  trackAttr = 'data-timeline-track',
  onBarCommit,
  onCreate,
  holdPreview,
}: {
  timeline: Timeline;
  /** Data-атрибут DOM-элемента дорожки для вычисления её геометрии. */
  trackAttr?: string;
  /** Применить перенос; возвращает новые даты/время или `null`, если менять нечего. */
  onBarCommit: (
    itemId: string,
    edge: DragEdge,
    delta: number,
    unit: 'day' | 'slot',
  ) => GesturePeriod | null;
  onCreate: (
    rowId: string,
    startDate: string,
    endDate: string,
    time?: { startTime: string; endTime: string },
  ) => void;
  /** Правка ждёт подтверждения: полоса остаётся на новом месте, пока не решат. */
  holdPreview?: () => boolean;
}) {
  const [gesture, setGesture] = useState<TimelineGesture | null>(null);
  const startDrag = useWindowPointerDrag();
  const suppressClick = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSettleTimer = useCallback(() => {
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = null;
  }, []);
  useEffect(() => clearSettleTimer, [clearSettleTimer]);

  /** Данные обновились — снимает зафиксированный предпросмотр отпущенной полосы. */
  const settle = useCallback(() => {
    clearSettleTimer();
    setGesture((current) => (current?.kind === 'bar' && current.settled ? null : current));
  }, [clearSettleTimer]);

  /** Был ли только что жест-перетаскивание (клик по полосе тогда гасится). */
  const consumeClick = useCallback(() => {
    const dragged = suppressClick.current;
    suppressClick.current = false;
    return dragged;
  }, []);

  const finish = useCallback((dragged: boolean) => {
    suppressClick.current = dragged;
    setTimeout(() => {
      suppressClick.current = false;
    }, 0);
  }, []);

  const startBarDrag = useCallback(
    (rowId: string, itemId: string, edge: DragEdge, event: PointerEvent<HTMLElement>) => {
      const track = event.currentTarget.closest<HTMLElement>(`[${trackAttr}]`);
      if (event.button !== 0 || event.pointerType === 'touch' || !track) return;
      const initialRect = track.getBoundingClientRect();
      if (initialRect.width <= 0) return;
      clearSettleTimer();
      const unit: 'day' | 'slot' = timeline.scale === 'day' ? 'slot' : 'day';
      const stepCount = unit === 'slot' ? DAY_SLOTS : timeline.dayCount;
      const startOffsetPx = event.clientX - initialRect.left;
      let dragged = false;
      let delta = 0;
      startDrag({
        onMove: (move) => {
          const rect = track.getBoundingClientRect();
          if (rect.width <= 0) return;
          const offset = move.clientX - rect.left - startOffsetPx;
          if (!dragged && Math.abs(offset) < CLICK_SLOP_PX) return;
          const next = dayDelta(offset, rect.width / stepCount);
          if (dragged && next === delta) return;
          dragged = true;
          delta = next;
          setGesture({ kind: 'bar', rowId, itemId, edge, unit, delta });
        },
        onEnd: () => {
          finish(dragged);
          const settled = dragged && delta !== 0 ? onBarCommit(itemId, edge, delta, unit) : null;
          if (!settled) {
            setGesture(null);
            return;
          }
          setGesture({ kind: 'bar', rowId, itemId, edge, unit, delta, settled });
          settleTimer.current = setTimeout(() => {
            if (!holdPreview?.()) settle();
          }, SETTLE_TIMEOUT_MS);
        },
        onCancel: () => {
          finish(false);
          setGesture(null);
        },
      });
    },
    [
      clearSettleTimer,
      finish,
      holdPreview,
      onBarCommit,
      settle,
      startDrag,
      timeline.dayCount,
      timeline.scale,
      trackAttr,
    ],
  );

  const startCreate = useCallback(
    (rowId: string, event: PointerEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.button !== 0 || event.pointerType === 'touch') return;
      const track = event.currentTarget;
      const initialRect = track.getBoundingClientRect();
      if (initialRect.width <= 0) return;
      const startOffsetPx = event.clientX - initialRect.left;

      if (timeline.scale === 'day') {
        const lastSlot = DAY_SLOTS - 1;
        const slotAt = (clientX: number, rect: DOMRect) =>
          Math.min(
            lastSlot,
            Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * DAY_SLOTS)),
          );
        const fromSlot = slotAt(event.clientX, initialRect);
        let toSlot = fromSlot;
        let dragged = false;
        const bounds = (a: number, b: number) => ({
          startTime: slotToTime(Math.min(a, b)),
          endTime: slotToTime(Math.max(a, b) + 1),
        });
        startDrag({
          onMove: (move) => {
            const rect = track.getBoundingClientRect();
            if (rect.width <= 0) return;
            const offset = move.clientX - rect.left - startOffsetPx;
            if (!dragged && Math.abs(offset) < CLICK_SLOP_PX) return;
            const next = slotAt(move.clientX, rect);
            if (dragged && next === toSlot) return;
            dragged = true;
            toSlot = next;
            setGesture({
              kind: 'create',
              rowId,
              fromIndex: 0,
              toIndex: 0,
              fromSlot,
              toSlot,
              ...bounds(fromSlot, toSlot),
            });
          },
          onEnd: () => {
            setGesture(null);
            if (!dragged) return;
            onCreate(rowId, timeline.from, timeline.from, bounds(fromSlot, toSlot));
          },
          onCancel: () => setGesture(null),
        });
        return;
      }

      const last = timeline.dayCount - 1;
      const indexAt = (clientX: number, rect: DOMRect) =>
        Math.min(last, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * (last + 1))));
      const fromIndex = indexAt(event.clientX, initialRect);
      let toIndex = fromIndex;
      let dragged = false;
      startDrag({
        onMove: (move) => {
          const rect = track.getBoundingClientRect();
          if (rect.width <= 0) return;
          const offset = move.clientX - rect.left - startOffsetPx;
          if (!dragged && Math.abs(offset) < CLICK_SLOP_PX) return;
          const next = indexAt(move.clientX, rect);
          if (dragged && next === toIndex) return;
          dragged = true;
          toIndex = next;
          setGesture({ kind: 'create', rowId, fromIndex, toIndex });
        },
        onEnd: () => {
          setGesture(null);
          if (!dragged) return;
          onCreate(
            rowId,
            shiftCalendarDate(timeline.from, Math.min(fromIndex, toIndex)),
            shiftCalendarDate(timeline.from, Math.max(fromIndex, toIndex)),
          );
        },
        onCancel: () => {
          setGesture(null);
        },
      });
    },
    [onCreate, startDrag, timeline.dayCount, timeline.from, timeline.scale],
  );

  return useMemo(
    () => ({ gesture, startBarDrag, startCreate, consumeClick, settle }),
    [gesture, startBarDrag, startCreate, consumeClick, settle],
  );
}
