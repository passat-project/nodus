import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';
import type { DashboardWidthMode } from '@nodus/contracts';

const STORAGE_KEY = 'nodus-dashboard-width-override-v1';

/** Безопасно читает личный выбор ширины просмотра (`standard` / `full`) из `localStorage`. */
function readWidthOverride(): DashboardWidthMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'standard' || raw === 'full') return raw;
    return null;
  } catch {
    return null;
  }
}

/**
 * Измеряет фактическую ширину контейнера полотна через `ResizeObserver` и хранит
 * личный override ширины просмотра на широких мониторах (`>= 1800px`, Р4 #1466).
 */
export function useWidthPreference(containerRef: RefObject<HTMLElement | null>) {
  const [containerWidth, setContainerWidth] = useState(0);
  const [widthOverride, setWidthOverrideState] = useState<DashboardWidthMode | null>(
    readWidthOverride,
  );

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

  const setWidthOverride = useCallback((next: DashboardWidthMode | null) => {
    setWidthOverrideState(next);
    try {
      if (next === null) {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      // Игнорируем отказ хранилища в приватном режиме браузера.
    }
  }, []);

  return { containerWidth, widthOverride, setWidthOverride };
}
