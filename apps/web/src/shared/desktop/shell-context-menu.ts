import { isDesktopShell } from './desktop-bridge-global.js';

/**
 * Поля ввода сообщения в оболочке (#1081): правый клик открывал стандартное
 * меню WebView2 («Направление письма», прочие пункты движка браузера) — пункты
 * работают криво и ломают вёрстку поля. Tauri 2 не даёт настройки выключения
 * этого меню; принятый путь — гасить `contextmenu` на странице (wry #30).
 * Копирование и вставка — горячими клавишами, они не затронуты; в браузере
 * штатное меню остаётся.
 */
export function suppressShellContextMenu(event: { preventDefault: () => void }): void {
  if (isDesktopShell()) event.preventDefault();
}
