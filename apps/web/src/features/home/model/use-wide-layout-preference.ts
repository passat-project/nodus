import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';

import type { WideLayoutPreference } from './responsive-layout.js';

const STORAGE_KEY = 'nodus-home-wide-layout-v1';

/** Безопасно читает личное предпочтение раскладки широкого монитора из `localStorage`. */
function readWidePreference(): WideLayoutPreference {
  if (typeof window === 'undefined') return 'dual';
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'single' ? 'single' : 'dual';
  } catch {
    return 'dual';
  }
}

/**
 * Измеряет фактическую ширину рабочей зоны Главной через `ResizeObserver`
 * (реагирует на сворачивание левой рейки и ресайз окна) и хранит личный
 * выбор пользователя между двумя крыльями и одной колонкой на широких экранах.
 */
export function useWideLayoutPreference(containerRef: RefObject<HTMLElement | null>) {
  const [containerWidth, setContainerWidth] = useState(0);
  const [widePreference, setWidePreferenceState] =
    useState<WideLayoutPreference>(readWidePreference);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measure = () => {
      const next = Math.round(el.clientWidth);
      setContainerWidth((prev) => (prev === next ? prev : next));
    };
    measure();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);

  const setWidePreference = useCallback((next: WideLayoutPreference) => {
    setWidePreferenceState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Игнорируем отказ хранилища в приватном режиме браузера.
    }
  }, []);

  return { containerWidth, widePreference, setWidePreference };
}
