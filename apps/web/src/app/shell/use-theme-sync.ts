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
  const initialThemeRef = useRef(theme);
  const shellReadyRef = useRef(!isDesktopShell());

  // При старте в оболочке сначала проверяем, не выбрал ли пользователь тему
  // на экране подключения до навигации на портал.
  useEffect(() => {
    if (!isDesktopShell()) return;
    let alive = true;
    void desktopGetUiTheme().then((shellTheme) => {
      if (!alive) return;
      shellReadyRef.current = true;
      const current = useShellStore.getState().theme;
      const userChangedBeforeSync = current !== initialThemeRef.current;
      if (shellTheme && !userChangedBeforeSync && shellTheme !== current) {
        useShellStore.getState().setTheme(shellTheme);
      } else {
        void desktopSetUiTheme(current);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  // Применяем тему к DOM (и <meta name="theme-color"> для PWA) на каждом изменении,
  // а в оболочку отправляем после первичной сверки или при явной смене пользователем.
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light') delete root.dataset.theme;
    else root.dataset.theme = theme;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', theme === 'dark' ? '#0a0a0b' : '#f4f2f0');
    }
    if (shellReadyRef.current || theme !== initialThemeRef.current) {
      void desktopSetUiTheme(theme);
    }
  }, [theme]);
}
