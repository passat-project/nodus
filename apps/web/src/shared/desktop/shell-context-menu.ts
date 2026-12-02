import { getDesktopBridge, isDesktopShell } from './desktop-bridge-global.js';

/**
 * Первая оболочка с нативным фильтром контекстного меню (#1131): оболочка
 * сама выкидывает из штатного меню «Направление письма», оставляя подсказки
 * орфографии и копировать/вставить. Веб-подавление (#1081) нужно только
 * оболочкам СТАРШЕ этой версии — обновившимся фильтр уже даёт чистое меню.
 * Оболочка ставится по решению пользователя (#263), поэтому гейт по версии,
 * а не безусловное подавление.
 */
const CONTEXT_MENU_FILTER_SHELL_VERSION = '1.0.26';

/**
 * Поля ввода сообщения в оболочке (#1081): правый клик открывал стандартное
 * меню WebView2 («Направление письма», прочие пункты движка браузера) —
 * пункты работали криво и ломали вёрстку поля. Гасим `contextmenu`, пока
 * оболочка не умеет фильтровать меню нативно; версию не отдали или не
 * распознали — гасим (безопасный дефолт прежнего поведения). В браузере
 * штатное меню остаётся.
 */
export function suppressShellContextMenu(event: { preventDefault: () => void }): void {
  if (isDesktopShell() && shellSuppressesContextMenu(getDesktopBridge()?.shellVersion)) {
    event.preventDefault();
  }
}

/** Гейт: гасить ли меню на оболочке этой версии (#1131). */
export function shellSuppressesContextMenu(shellVersion: string | undefined): boolean {
  return compareVersions(shellVersion ?? '', CONTEXT_MENU_FILTER_SHELL_VERSION) < 0;
}

/** Числовое сравнение «1.2.3»; отсутствующий/нераспознанный сегмент = 0. */
function compareVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10));
  const right = b.split('.').map((part) => Number.parseInt(part, 10));
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const aPart = Number.isNaN(left[i] ?? Number.NaN) ? 0 : left[i]!;
    const bPart = Number.isNaN(right[i] ?? Number.NaN) ? 0 : right[i]!;
    if (aPart !== bPart) return aPart < bPart ? -1 : 1;
  }
  return 0;
}
