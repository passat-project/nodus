import { useEffect } from 'react';

import { isDesktopShell } from '../desktop/desktop-bridge.js';

/** Расширение Navigator для Badging API (Chromium Android/Desktop, iOS 16.4+ PWA). */
type BadgingNavigator = Navigator & {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

/**
 * Обновляет цифровой счётчик на иконке установленного PWA через Badging API (#1283).
 * Внутри десктопной оболочки Tauri и на браузерах без поддержки работает как no-op.
 * При размонтировании (выход из аккаунта / истечение сессии) очищает бейдж (AUD-005).
 */
export function useAppBadge(count: number): void {
  useEffect(() => {
    if (typeof navigator === 'undefined' || isDesktopShell()) return;
    const nav = navigator as BadgingNavigator;
    if (count > 0 && typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(count).catch(() => undefined);
    } else if (count <= 0 && typeof nav.clearAppBadge === 'function') {
      void nav.clearAppBadge().catch(() => undefined);
    }
  }, [count]);

  // Очистка счётчика при размонтировании AppShell (logout / 401), чтобы на общем
  // устройстве не оставался бейдж предыдущего сотрудника.
  useEffect(() => {
    return () => {
      if (typeof navigator === 'undefined' || isDesktopShell()) return;
      const nav = navigator as BadgingNavigator;
      if (typeof nav.clearAppBadge === 'function') {
        void nav.clearAppBadge().catch(() => undefined);
      }
    };
  }, []);
}
