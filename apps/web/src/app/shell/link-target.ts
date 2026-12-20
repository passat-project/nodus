import { cardRefFromString, isCardId, parseCardStack, type CardRef } from './card-stack.js';

/** Куда ведёт ссылка из интерфейса портала (классификация для перехватчика).
 *
 *  - `cards` — внутренняя карточка стека (deep-link `?cards=…` или `portal://…`):
 *    открываем ВНУТРИ приложения, без браузера и новой вкладки;
 *  - `internal` — адрес СВОЕГО портала (сообщение, беседа, страница): внутри
 *    приложения — роутером, из другой программы — через `nodus://open` (#1126);
 *  - `external` — внешний http(s): в десктоп-оболочке — системный браузер;
 *  - `system` — `mailto:`/`tel:`: системное приложение (почта/телефон);
 *  - `default` — всё остальное: штатное поведение браузера/навигации.
 *
 *  Функция чистая (задаётся base) — тестируется без DOM. */
export type LinkTarget =
  | { kind: 'default' }
  | { kind: 'cards'; cards: CardRef[]; url?: string }
  | { kind: 'internal'; url: string }
  | { kind: 'external'; url: string }
  | { kind: 'system'; url: string };

/** Канонический URI сущности `portal://<вид>/<id>` (api-conventions; включает `process-type`/`project-type`, W16-08). */
const PORTAL_URI_RE = /^portal:\/\/([a-z_-]+)\/(.+)$/i;

/** Маршруты, которые остаются за браузером: вход, восстановление пароля, приглашение, сброс —
 *  «там, где ссылку открыли» (в приложении у сотрудника уже есть сессия). */
const BROWSER_OWNED_ROUTES = [
  /^\/login(\/|$)/,
  /^\/forgot-password(\/|$)/,
  /^\/invite\//,
  /^\/reset\//,
];

/** Адрес файла (статика, установщик — расширение в последнем сегменте). */
const FILE_PATH_RE = /\.[a-z0-9]{2,5}$/i;

/** Адрес маршрута портала — путь с запросом и якорем, без origin. null — не
 *  маршрут: API, файл или маршрут, принадлежащий браузеру. Одна классификация
 *  для перехватчика кликов и моста «браузер → приложение» (#1126). */
export function internalRouteOf(url: URL): string | null {
  const path = url.pathname;
  if (path.startsWith('/api/') || FILE_PATH_RE.test(path)) return null;
  if (BROWSER_OWNED_ROUTES.some((route) => route.test(path))) return null;
  return `${path}${url.search}${url.hash}`;
}

export function resolveLinkTarget(href: string, base: string): LinkTarget {
  // Чистый якорь — переход внутри страницы, не ссылка на маршрут.
  if (href.startsWith('#')) return { kind: 'default' };
  const portal = PORTAL_URI_RE.exec(href);
  if (portal) {
    const id = portal[2]!;
    if (!isCardId(id)) return { kind: 'default' };
    const ref = cardRefFromString(`${portal[1]!.toLowerCase()}:${id}`);
    return ref
      ? {
          kind: 'cards',
          cards: [ref],
          url: `/?cards=${encodeURIComponent(`${ref.kind}:${ref.id}`)}`,
        }
      : { kind: 'default' };
  }

  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return { kind: 'default' };
  }

  if (url.protocol === 'mailto:' || url.protocol === 'tel:') {
    return { kind: 'system', url: url.href };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'default' };

  let baseOrigin: string;
  try {
    baseOrigin = new URL(base).origin;
  } catch {
    return { kind: 'default' };
  }
  if (url.origin !== baseOrigin) return { kind: 'external', url: url.href };

  // parseCardStack уже отбрасывает не-UUID id (#908): второй проверки нет.
  const cards = parseCardStack(url.searchParams.get('cards'), url.searchParams.get('occ'));
  if (cards.length > 0) {
    const routeUrl = internalRouteOf(url);
    return routeUrl ? { kind: 'cards', cards, url: routeUrl } : { kind: 'cards', cards };
  }
  const internal = internalRouteOf(url);
  return internal === null ? { kind: 'default' } : { kind: 'internal', url: internal };
}
