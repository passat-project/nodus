import { useEffect, useRef } from 'react';

import {
  desktopGetUiTheme,
  desktopSetUiTheme,
  isDesktopShell,
} from '../../shared/desktop/desktop-bridge.js';
import { useShellStore } from './shell-store.js';

/**
 * Корневая синхронизация темы UI (`useShellStore.theme` ↔ DOM ↔ десктоп-оболочка, #1505):
 * живёт в `App`, чтобы переключение темы работало не только внутри `AppShell`,
 * но и на странице входа `LoginPage`.
 *
 * При первом монтировании в десктоп-оболочке проверяет `desktopGetUiTheme()`:
 * если пользователь переключил тему на экране подключения оболочки до перехода
 * на портал, портал подхватывает этот выбор и сохраняет в `nodus-shell-v1`.
 */
export function useThemeSync(): void {
  const theme = useShellStore((s) => s.theme);
  const prevThemeRef = useRef(theme);
  /** Невозвратный latch-флаг ручной смены темы: защищает даже двойной клик
   *  (`light → dark → light`) до резолва `desktopGetUiTheme()` от отката (#1505). */
  const userChangedRef = useRef(false);
  const shellReadyRef = useRef(!isDesktopShell());

  // При старте в оболочке сначала проверяем персистентную тему оболочки.
  useEffect(() => {
    if (!isDesktopShell()) return;
    let alive = true;
    void desktopGetUiTheme().then((shellTheme) => {
      if (!alive) return;
      shellReadyRef.current = true;
      const current = useShellStore.getState().theme;
      if (shellTheme && !userChangedRef.current && shellTheme !== current) {
        prevThemeRef.current = shellTheme;
        useShellStore.getState().setTheme(shellTheme);
      } else {
        void desktopSetUiTheme(current).catch(() => undefined);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  // Применяем тему к DOM (и <meta name="theme-color"> для PWA) на каждом изменении,
  // а в оболочку отправляем после первичной сверки или при явной смене пользователем.
  useEffect(() => {
    if (prevThemeRef.current !== theme) {
      prevThemeRef.current = theme;
      userChangedRef.current = true;
    }
    const root = document.documentElement;
    if (theme === 'light') delete root.dataset.theme;
    else root.dataset.theme = theme;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', theme === 'dark' ? '#0a0a0b' : '#f4f2f0');
    }
    if (shellReadyRef.current || userChangedRef.current) {
      void desktopSetUiTheme(theme).catch(() => undefined);
    }
  }, [theme]);
}
