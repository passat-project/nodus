import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { shiftAbsenceDate } from '@nodus/contracts';

import { useWindowPointerDrag } from '../../../shared/ui/use-window-pointer-drag.js';
import { dayDelta, type DragEdge } from './drag-math.js';
import type { Timeline } from './timeline-scale.js';

export interface GesturePeriod {
  startDate: string;
  endDate: string | null;
}

/** Жест на графике: перетаскивание полосы либо выделение дней под новую запись. */
export type TimelineGesture =
  | {
      kind: 'bar';
      userId: string;
      absenceId: string;
      edge: DragEdge;
      delta: number;
      /** Жест отпущен и отправлен: полоса держит новые даты, пока не придут данные. */
      settled?: GesturePeriod;
    }
  | { kind: 'create'; userId: string; fromIndex: number; toIndex: number };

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
  /** Применить перенос; возвращает новые даты или `null`, если менять нечего. */
  onBarCommit: (absenceId: string, edge: DragEdge, delta: number) => GesturePeriod | null;
  onCreate: (userId: string, startDate: string, endDate: string) => void;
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
      clearSettleTimer();
      const dayWidth = track.getBoundingClientRect().width / timeline.dayCount;
      const startX = event.clientX;
      let dragged = false;
      let delta = 0;
      startDrag({
        onMove: (move) => {
          const offset = move.clientX - startX;
          if (!dragged && Math.abs(offset) < CLICK_SLOP_PX) return;
          const next = dayDelta(offset, dayWidth);
          if (dragged && next === delta) return;
          dragged = true;
          delta = next;
          setGesture({ kind: 'bar', userId, absenceId, edge, delta });
        },
        onEnd: () => {
          finish(dragged);
          const settled = dragged && delta !== 0 ? onBarCommit(absenceId, edge, delta) : null;
          if (!settled) {
            setGesture(null);
            return;
          }
          setGesture({ kind: 'bar', userId, absenceId, edge, delta, settled });
          settleTimer.current = setTimeout(() => {
            // Пока открыто подтверждение, полоса зафиксирована там, куда её
            // сдвинули: предпросмотр не должен прыгать назад «сам».
            if (!holdPreview?.()) settle();
          }, SETTLE_TIMEOUT_MS);
        },
      });
    },
    [clearSettleTimer, finish, holdPreview, onBarCommit, settle, startDrag, timeline.dayCount],
  );

  const startCreate = useCallback(
    (userId: string, event: PointerEvent<HTMLElement>) => {
      // Только пустое место дорожки: нажатие на полосу — её жест, не выделение.
      if (event.target !== event.currentTarget) return;
      if (event.button !== 0 || event.pointerType === 'touch') return;
      const rect = event.currentTarget.getBoundingClientRect();
      const last = timeline.dayCount - 1;
      const indexAt = (clientX: number) =>
        Math.min(last, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * (last + 1))));
      const fromIndex = indexAt(event.clientX);
      let toIndex = fromIndex;
      setGesture({ kind: 'create', userId, fromIndex, toIndex });
      startDrag({
        onMove: (move) => {
          const next = indexAt(move.clientX);
          if (next === toIndex) return;
          toIndex = next;
          setGesture({ kind: 'create', userId, fromIndex, toIndex });
        },
        onEnd: () => {
          setGesture(null);
          onCreate(
            userId,
            shiftAbsenceDate(timeline.from, Math.min(fromIndex, toIndex)),
            shiftAbsenceDate(timeline.from, Math.max(fromIndex, toIndex)),
          );
        },
      });
    },
    [onCreate, startDrag, timeline.dayCount, timeline.from],
  );

  return useMemo(
    () => ({ gesture, startBarDrag, startCreate, consumeClick, settle }),
    [gesture, startBarDrag, startCreate, consumeClick, settle],
  );
}
