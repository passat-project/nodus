import { useLayoutEffect, useRef, useState } from 'react';
import { DRAWER_DURATION_MS } from '../ui/panel/drawer-motion.js';

/** Удержание полосы поста при смене открытого треда (#1636): ширина колонки
 *  ленты анимируется `DRAWER_DURATION_MS`, длинный пост перестраивается по
 *  высоте — всё это время окно ленты держит нижнюю кромку `[data-thread-strip]`
 *  поста в точке клика. После перехода плюс запас на последний кадр ширины
 *  удержание снимается, якорь снова обычный (первый видимый ряд / низ). */
export const STRIP_HOLD_MS = DRAWER_DURATION_MS + 60;

/**
 * Возвращает id поста, полосу которого надо удержать: при открытии — нового
 * открытого поста, при закрытии — закрываемого (прежнего). Первый рендер
 * (лента уже смонтирована с открытым тредом из адреса) удержание не включает.
 */
export function useThreadStripHold(
  openThreadId: string | null,
  holdMs: number = STRIP_HOLD_MS,
): string | null {
  const [holdStripOf, setHoldStripOf] = useState<string | null>(null);
  const prevRef = useRef<string | null>(openThreadId);
  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = openThreadId;
    if (prev === openThreadId) return;
    const affected = openThreadId ?? prev;
    if (affected) setHoldStripOf(affected);
    const timer = window.setTimeout(() => setHoldStripOf(null), holdMs);
    return () => window.clearTimeout(timer);
  }, [openThreadId, holdMs]);
  return holdStripOf;
}
