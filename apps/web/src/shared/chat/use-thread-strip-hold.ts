import { useLayoutEffect, useRef, useState } from 'react';
import { DRAWER_DURATION_MS } from '../ui/panel/drawer-motion.js';

/** Удержание полосы поста при смене открытого треда (#1636): ширина колонки
 *  ленты анимируется `DRAWER_DURATION_MS`, длинный пост перестраивается по
 *  высоте — всё это время окно ленты держит нижнюю кромку `[data-thread-strip]`
 *  поста в точке клика. После перехода плюс запас на последний кадр ширины
 *  удержание снимается, якорь снова обычный (первый видимый ряд / низ). */
export const STRIP_HOLD_MS = DRAWER_DURATION_MS + 60;

/** Запрос удержания: пост и эпоха перехода (каждое изменение openThreadId —
 *  новый захват, даже если это тот же пост: после отмены ручным вводом
 *  закрытие того же треда обязано снова удержать полосу). */
export interface ThreadStripHold {
  messageId: string;
  epoch: number;
}

/**
 * Возвращает пост, полосу которого надо удержать: при открытии — нового
 * открытого поста, при закрытии — закрываемого (прежнего). Первый рендер
 * (лента уже смонтирована с открытым тредом из адреса) удержание не включает.
 */
export function useThreadStripHold(
  openThreadId: string | null,
  holdMs: number = STRIP_HOLD_MS,
): ThreadStripHold | null {
  const [hold, setHold] = useState<ThreadStripHold | null>(null);
  const prevRef = useRef<string | null>(openThreadId);
  const epochRef = useRef(0);
  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = openThreadId;
    if (prev === openThreadId) return;
    const affected = openThreadId ?? prev;
    if (affected) {
      epochRef.current += 1;
      setHold({ messageId: affected, epoch: epochRef.current });
    }
    const timer = window.setTimeout(() => setHold(null), holdMs);
    return () => window.clearTimeout(timer);
  }, [openThreadId, holdMs]);
  return hold;
}
