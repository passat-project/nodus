import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * Реактивно сообщает, уже ли ширина DOM-контейнера порога `maxWidthPx` (#1869, #1870).
 *
 * Нужен для адаптивных сплит-экранов и плотных шапок, которые зависят от
 * доступной ширины рабочей зоны, а не только от вьюпорта: на десктопной
 * оболочке с развёрнутой левой рейкой ширина контента меньше 1024 px даже на
 * ноутбучных экранах. В jsdom/SSR (ширина 0) и без `ResizeObserver` остаётся
 * `false` — десктопная раскладка по умолчанию не ломается.
 */
export function useElementWidthBelow<T extends HTMLElement>(
  maxWidthPx: number,
): { ref: RefObject<T | null>; below: boolean } {
  const ref = useRef<T | null>(null);
  const [below, setBelow] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      if (width > 0) setBelow(width < maxWidthPx);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [maxWidthPx]);

  return { ref, below };
}
