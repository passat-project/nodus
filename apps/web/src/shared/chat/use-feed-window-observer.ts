import { useLayoutEffect, useRef, type RefObject } from 'react';

import type { BlockEls } from './feed-window-geometry.js';
import type { FeedWindowRange } from './feed-window-core.js';

/**
 * Рост строк окна ленты (картинки, превью, шрифт, ширина колонки): блоки окна
 * стоят под ResizeObserver — уведомление приходит после раскладки, до
 * отрисовки кадра, и хозяин успевает удержать якорь и переставить окно в том
 * же кадре. Подписка — только на блоки текущего окна; окно переставилось —
 * подписка переезжает на новые блоки.
 */
export function useFeedResizeObserver({
  keys,
  range,
  blockEls,
  onResize,
}: {
  keys: readonly string[];
  range: FeedWindowRange;
  blockEls: RefObject<BlockEls>;
  /** Проход геометрии хозяина (удержать якорь, переставить окно). */
  onResize: () => void;
}): void {
  const observed = useRef(new Map<string, HTMLElement>());
  const resizeObserver = useRef<ResizeObserver | null>(null);
  // Колбэк — по рефу: наблюдатель живёт одну жизнь, а зовёт последнюю версию.
  const callback = useRef(onResize);
  callback.current = onResize;
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => callback.current());
    resizeObserver.current = observer;
    return () => {
      observer.disconnect();
      resizeObserver.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const observer = resizeObserver.current;
    if (!observer) return;
    const mounted = new Set<string>();
    for (let i = range.start; i < range.end; i++) {
      const key = keys[i] ?? '';
      const el = blockEls.current.get(key);
      if (!el) continue;
      mounted.add(key);
      if (!observed.current.has(key)) {
        observer.observe(el);
        observed.current.set(key, el);
      }
    }
    for (const [key, el] of observed.current) {
      if (mounted.has(key)) continue;
      observer.unobserve(el);
      observed.current.delete(key);
    }
  });
}
