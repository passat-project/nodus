import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';
import type { DashboardWidthMode } from '@nodus/contracts';

import { useAuthStore } from '../../auth-store.js';
import { registerSessionReset } from '../../session-reset.js';

const LEGACY_STORAGE_KEY = 'nodus-dashboard-width-override-v1';

/** Ключ хранения предпочтения ширины дашборда для конкретного пользователя (W14-13). */
export function dashboardWidthStorageKey(userId: string): string {
  return `${LEGACY_STORAGE_KEY}:${userId}`;
}

/** Удаляет устаревший общий ключ ширины дашборда без привязки к пользователю. */
export function clearLegacyWidthStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Игнорируем отказ хранилища в приватном режиме браузера.
  }
}

registerSessionReset(() => {
  clearLegacyWidthStorage();
});

/** Безопасно читает личный выбор ширины просмотра (`standard` / `full`) из `localStorage`. */
function readWidthOverride(userId: string | null): DashboardWidthMode | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const raw = window.localStorage.getItem(dashboardWidthStorageKey(userId));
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
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [widthOverride, setWidthOverrideState] = useState<DashboardWidthMode | null>(() =>
    readWidthOverride(userId),
  );
  const [prevUserId, setPrevUserId] = useState(userId);

  // Перечитываем настройку ширины при входе/выходе/смене пользователя (W14-13).
  if (prevUserId !== userId) {
    setPrevUserId(userId);
    clearLegacyWidthStorage();
    setWidthOverrideState(readWidthOverride(userId));
  }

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

  const setWidthOverride = useCallback(
    (next: DashboardWidthMode | null) => {
      setWidthOverrideState(next);
      if (!userId || typeof window === 'undefined') return;
      try {
        const key = dashboardWidthStorageKey(userId);
        if (next === null) {
          window.localStorage.removeItem(key);
        } else {
          window.localStorage.setItem(key, next);
        }
      } catch {
        // Игнорируем отказ хранилища в приватном режиме браузера.
      }
    },
    [userId],
  );

  return { containerWidth, widthOverride, setWidthOverride };
}
