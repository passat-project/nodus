import { useEffect, useLayoutEffect, useRef } from 'react';

import { useChatPrefs } from '../../shared/chat/chat-prefs.js';
import { resolveChatWallpaper } from '../../shared/chat/chat-wallpapers.js';
import {
  desktopGetUiTheme,
  desktopSetUiTheme,
  isDesktopShell,
} from '../../shared/desktop/desktop-bridge.js';
import { resolvePortalBackdrop } from '../../shared/lib/portal-themes.js';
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
  const backdrop = useShellStore((s) => s.backdrop);
  const chatWallpaperId = useChatPrefs((s) => s.wallpaperId);
  const chatCustomPhotoUrl = useChatPrefs((s) => s.customPhotoUrl);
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

  // Синхронизируем персональный фон периметра (`data-backdrop*` и CSS-переменные)
  // на `<html>` синхронно до отрисовки (useLayoutEffect), чтобы при F5 после снятия
  // boot-splash не проскакивал кадр со стандартным фоном (#1566).
  useLayoutEffect(() => {
    const root = document.documentElement;
    const resolved = resolvePortalBackdrop(backdrop, theme);
    if (resolved.kind === 'default') {
      delete root.dataset.backdrop;
      delete root.dataset.backdropKind;
      root.style.removeProperty('--portal-backdrop-image');
      root.style.removeProperty('--portal-backdrop-bg');
      return;
    }
    root.dataset.backdrop = backdrop;
    root.dataset.backdropKind = resolved.kind;
    if (resolved.kind === 'photo' && resolved.imageUrl) {
      root.style.setProperty('--portal-backdrop-image', `url('${resolved.imageUrl}')`);
      root.style.removeProperty('--portal-backdrop-bg');
    } else if (resolved.kind === 'color' && resolved.colorBg) {
      root.style.setProperty('--portal-backdrop-bg', resolved.colorBg);
      root.style.removeProperty('--portal-backdrop-image');
    }
  }, [backdrop, theme]);

  // Синхронизируем персональный фото-фон мессенджера (`data-chat-wp-kind` и
  // `--chat-wp-photo`) на `<html>` до отрисовки; для `'default'` атрибуты
  // снимаются и работает штатный SVG-фон `.chat-wallpaper` (ADR-0040).
  useLayoutEffect(() => {
    const root = document.documentElement;
    const resolved = resolveChatWallpaper(chatWallpaperId, chatCustomPhotoUrl);
    if (resolved.kind === 'photo' && resolved.photoUrl) {
      root.dataset.chatWpKind = 'photo';
      root.style.setProperty('--chat-wp-photo', `url("${resolved.photoUrl}")`);
      return;
    }
    delete root.dataset.chatWpKind;
    root.style.removeProperty('--chat-wp-photo');
  }, [chatWallpaperId, chatCustomPhotoUrl]);
}
