import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { internalRouteOf } from './link-target.js';

/**
 * Мост «браузер → приложение» (#1126): `https://`-ссылку на портал из другой
 * программы (письмо, документ, адресная строка) операционная система отдаёт
 * браузеру — приложение её не видит. Страница портала, открытая в обычном
 * браузере, не разворачивает интерфейс, а передаёт адрес приложению через его
 * протокол (`nodus://open?url=…`; приём — в оболочке) и оставляет запасные
 * действия. Так работают все приложения со своим протоколом (Discord, Teams,
 * Figma, Notion): https приложение у системы не отберёт.
 *
 * Мост НЕ нужен: в оболочке; на телефоне (приложения для телефонов нет); на
 * адресах разработки (loopback) и в автоматизации (e2e); на маршрутах входа и
 * приглашений; во вкладке, где выбрали «Открыть в браузере».
 */

/** Флаг sessionStorage: в этой вкладке пользователь выбрал веб-версию. */
export const HANDOFF_ALLOW_KEY = 'nodus-browser-handoff-allowed';

/** localhost и его поддомены, петля IPv4/IPv6. */
const LOOPBACK_HOST = /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i;

/** Окно, по которому принимается решение (реальное или подставное в тестах). */
export interface HandoffWindow {
  location: { href: string };
  navigator: { userAgent: string; userAgentData?: { mobile?: boolean }; webdriver?: boolean };
  sessionStorage: { getItem(key: string): string | null };
}

/** Адрес портала в deep link приложения (`nodus://open?url=…`). */
export function handoffDeepLink(href: string): string {
  return `nodus://open?url=${encodeURIComponent(href)}`;
}

/** Телефон в браузере: мобильный флаг Chromium или телефонный User-Agent. */
export function isMobileBrowser(nav: { userAgent: string; mobile?: boolean }): boolean {
  return nav.mobile === true || /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent);
}

export function needsHandoff(env: {
  inShell: boolean;
  href: string;
  mobile: boolean;
  automation: boolean;
  allowed: boolean;
}): boolean {
  if (env.inShell || env.mobile || env.automation || env.allowed) return false;
  let url: URL;
  try {
    url = new URL(env.href);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (LOOPBACK_HOST.test(url.hostname)) return false;
  return internalRouteOf(url) !== null;
}

/** Адрес, который надо передать приложению (null — мост не нужен). */
export function handoffHrefOf(win: HandoffWindow = window): string | null {
  let allowed = false;
  try {
    allowed = win.sessionStorage.getItem(HANDOFF_ALLOW_KEY) === '1';
  } catch {
    // хранилище недоступно — считаем, что выбора не было
  }
  const nav = win.navigator;
  const needed = needsHandoff({
    inShell: isDesktopShell(),
    href: win.location.href,
    mobile: isMobileBrowser({ userAgent: nav.userAgent, mobile: nav.userAgentData?.mobile }),
    automation: nav.webdriver === true,
    allowed,
  });
  return needed ? win.location.href : null;
}

/** «Открыть в браузере»: до конца жизни вкладки портал открывается здесь. */
export function allowBrowserSession(): void {
  try {
    window.sessionStorage.setItem(HANDOFF_ALLOW_KEY, '1');
  } catch {
    // хранилище недоступно — выбор действует до перезагрузки (состояние App)
  }
}

/** Адрес уже уходит приложению: повторный автозапуск того же адреса не нужен
 *  (StrictMode в разработке монтирует эффект дважды; браузер и так принял бы
 *  лишь первый запуск — второй без жеста пользователя глушит антифлуд). */
let autoLaunched: string | null = null;

export function launchExternalOnce(deepLink: string): void {
  if (autoLaunched === deepLink) return;
  autoLaunched = deepLink;
  launchExternal(deepLink);
}

/**
 * Запуск своего протокола скрытым фреймом: страница остаётся на месте, даже
 * если схема не зарегистрирована (приложение не установлено) — переход
 * верхнего уровня увёл бы вкладку на страницу ошибки браузера.
 */
export function launchExternal(deepLink: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0';
  frame.src = deepLink;
  document.body.append(frame);
  window.setTimeout(() => frame.remove(), 10_000);
}
