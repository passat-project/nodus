import { useCallback, useEffect, useRef } from 'react';

/** Задержка долгого нажатия (мс, канон Telegram Mobile / iOS). */
const DEFAULT_DURATION_MS = 380;

/** Максимальное смещение пальца (px), при котором жест считается удержанием, а не скроллом. */
const MOVE_TOLERANCE_PX = 8;

export interface LongPressHandlers {
  onTouchStart: (event: React.TouchEvent) => void;
  onTouchMove: (event: React.TouchEvent) => void;
  onTouchEnd: () => void;
  onTouchCancel: () => void;
  onClickCapture: (event: React.MouseEvent) => void;
}

/**
 * Хук долгого нажатия на сенсорных экранах (#1283):
 * - запускает таймер на `touchstart` (1 палец) и отменяет при сдвиге > 8px (не мешает скроллу);
 * - после срабатывания подавляет ближайший синтетический `click` (в capture-фазе),
 *   чтобы поднятие пальца не открывало чат/ссылку под шторкой.
 */
export function useLongPress(
  onLongPress: (target: EventTarget | null) => void,
  options?: {
    enabled?: boolean;
    durationMs?: number;
    /** Опциональный фильтр цели (например, только по поверхности пузыря). */
    canStart?: (target: EventTarget | null) => boolean;
  },
): LongPressHandlers {
  const enabled = options?.enabled ?? true;
  const durationMs = options?.durationMs ?? DEFAULT_DURATION_MS;
  const canStart = options?.canStart;

  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;
  const canStartRef = useRef(canStart);
  canStartRef.current = canStart;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPosRef.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const onTouchStart = useCallback(
    (event: React.TouchEvent) => {
      if (!enabled || event.touches.length !== 1) return;
      if (canStartRef.current && !canStartRef.current(event.target)) return;
      const touch = event.touches[0];
      if (!touch) return;
      firedRef.current = false;
      startPosRef.current = { x: touch.clientX, y: touch.clientY };
      const target = event.target;
      clearTimer();
      startPosRef.current = { x: touch.clientX, y: touch.clientY };
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        firedRef.current = true;
        callbackRef.current(target);
      }, durationMs);
    },
    [enabled, durationMs, clearTimer],
  );

  const onTouchMove = useCallback(
    (event: React.TouchEvent) => {
      const start = startPosRef.current;
      const touch = event.touches[0];
      if (!start || !touch) return;
      const dx = Math.abs(touch.clientX - start.x);
      const dy = Math.abs(touch.clientY - start.y);
      if (dx > MOVE_TOLERANCE_PX || dy > MOVE_TOLERANCE_PX) {
        clearTimer();
      }
    },
    [clearTimer],
  );

  const onTouchEnd = useCallback(() => {
    clearTimer();
  }, [clearTimer]);

  const onTouchCancel = useCallback(() => {
    clearTimer();
  }, [clearTimer]);

  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (!firedRef.current) return;
    firedRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onClickCapture,
  };
}
