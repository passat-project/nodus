import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { shiftAbsenceDate } from '@nodus/contracts';

import { useWindowPointerDrag } from '../../../shared/ui/use-window-pointer-drag.js';
import { dayDelta, type DragEdge } from './drag-math.js';
import { DAY_SLOTS, slotToTime } from './timeline-hours.js';
import type { Timeline } from './timeline-scale.js';

export interface GesturePeriod {
  startDate: string;
  endDate: string | null;
  startTime?: string | null;
  endTime?: string | null;
}

/** Жест на графике: перетаскивание полосы либо выделение дней/часов под новую запись. */
export type TimelineGesture =
  | {
      kind: 'bar';
      userId: string;
      absenceId: string;
      edge: DragEdge;
      /** Единица смещения: календарные дни или 30-минутные слоты в представлении «День». */
      unit: 'day' | 'slot';
      delta: number;
      /** Жест отпущен и отправлен: полоса держит новые даты/время, пока не придут данные. */
      settled?: GesturePeriod;
    }
  | {
      kind: 'create';
      userId: string;
      fromIndex: number;
      toIndex: number;
      /** В представлении «День» протяжка выбирает 30-минутные слоты окна 08:00–20:00. */
      fromSlot?: number;
      toSlot?: number;
      startTime?: string;
      endTime?: string;
    };

/** Смещение, с которого нажатие считается перетаскиванием, а не кликом. */
const CLICK_SLOP_PX = 4;
/** Страховка: сколько полоса ждёт данных после отпускания. */
const SETTLE_TIMEOUT_MS = 1_500;

const trackOf = (element: HTMLElement): HTMLElement | null =>
  element.closest<HTMLElement>('[data-absence-track]');

/**
 * Жесты графика отсутствий (#1097): полосу тянут целиком (перенос) или за
 * край (срок), по пустому месту дорожки проводят — выделенные дни становятся
 * новым отсутствием. Шаг — день: ширина дня берётся из ширины дорожки.
 * После отпускания полоса остаётся на новом месте до прихода данных
 * (`settled`) — иначе она на кадр прыгала бы назад: кэш запросов уведомляет
 * подписчиков отдельной задачей. Клик после перетаскивания гасится.
 * Только мышь и перо: на сенсоре жест отдан прокрутке графика.
 */
export function useTimelineGestures({
  timeline,
  onBarCommit,
  onCreate,
  holdPreview,
}: {
  timeline: Timeline;
  /** Применить перенос; возвращает новые даты/время или `null`, если менять нечего. */
  onBarCommit: (
    absenceId: string,
    edge: DragEdge,
    delta: number,
    unit: 'day' | 'slot',
  ) => GesturePeriod | null;
  onCreate: (
    userId: string,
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

  /** Данные обновились — отпущенная полоса больше не нужна в предпросмотре. */
  const settle = useCallback(() => {
    clearSettleTimer();
    setGesture((current) => (current?.kind === 'bar' && current.settled ? null : current));
  }, [clearSettleTimer]);

  /** Был ли только что жест-перетаскивание (клик по полосе тогда не открывает окно). */
  const consumeClick = useCallback(() => {
    const dragged = suppressClick.current;
    suppressClick.current = false;
    return dragged;
  }, []);

  const finish = useCallback((dragged: boolean) => {
    suppressClick.current = dragged;
    // Клик приходит в той же задаче, что отпускание; дальше флаг не нужен
    // (иначе он погасил бы следующий Enter по полосе).
    setTimeout(() => {
      suppressClick.current = false;
    }, 0);
  }, []);

  const startBarDrag = useCallback(
    (userId: string, absenceId: string, edge: DragEdge, event: PointerEvent<HTMLElement>) => {
      const track = trackOf(event.currentTarget);
      if (event.button !== 0 || event.pointerType === 'touch' || !track) return;
      const initialRect = track.getBoundingClientRect();
      if (initialRect.width <= 0) return;
      clearSettleTimer();
      // В представлении «День» тянем по 30-минутным слотам, в остальных — по дням.
      const unit: 'day' | 'slot' = timeline.scale === 'day' ? 'slot' : 'day';
      const stepCount = unit === 'slot' ? DAY_SLOTS : timeline.dayCount;
      // Считаем смещение относительно левого края дорожки, чтобы горизонтальный скролл
      // во время жеста не ломал вычисление шагов.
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
          setGesture({ kind: 'bar', userId, absenceId, edge, unit, delta });
        },
        onEnd: () => {
          finish(dragged);
          const settled = dragged && delta !== 0 ? onBarCommit(absenceId, edge, delta, unit) : null;
          if (!settled) {
            setGesture(null);
            return;
          }
          setGesture({ kind: 'bar', userId, absenceId, edge, unit, delta, settled });
          settleTimer.current = setTimeout(() => {
            // Пока открыто подтверждение, полоса зафиксирована там, куда её
            // сдвинули: предпросмотр не должен прыгать назад «сам».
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
    ],
  );

  const startCreate = useCallback(
    (userId: string, event: PointerEvent<HTMLElement>) => {
      // Только пустое место дорожки: нажатие на полосу — её жест, не выделение.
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
              userId,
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
            onCreate(userId, timeline.from, timeline.from, bounds(fromSlot, toSlot));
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
          // Порог движения защищает от случайного клика (например, закрытия поповера фильтра).
          if (!dragged && Math.abs(offset) < CLICK_SLOP_PX) return;
          const next = indexAt(move.clientX, rect);
          if (dragged && next === toIndex) return;
          dragged = true;
          toIndex = next;
          setGesture({ kind: 'create', userId, fromIndex, toIndex });
        },
        onEnd: () => {
          setGesture(null);
          if (!dragged) return;
          onCreate(
            userId,
            shiftAbsenceDate(timeline.from, Math.min(fromIndex, toIndex)),
            shiftAbsenceDate(timeline.from, Math.max(fromIndex, toIndex)),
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
