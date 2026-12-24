/* global self */
/*
 * Service Worker для устанавливаемого PWA и Web Push Nodus (#1283).
 *
 * Осознанно НЕ регистрирует обработчик `fetch`:
 * - Chromium и Safari не требуют `fetch` handler для установки PWA/WebAPK;
 * - отсутствие кэширования `/api/`, `/version.json` и ассетов гарантирует 100%
 *   свежесть данных, штатную работу детекта обновлений и 0 конфликтов с ONLYOFFICE.
 *
 * Поддерживает стандарт Apple Declarative Web Push (`web_push: 8030`) с полной
 * обратной совместимостью для Android Chrome и iOS 16.4–18.3.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Ручное обновление установленного PWA (#1325) и оппортунистическое гашение
// уведомлений из шторки при прочтении на другом устройстве (#1624).
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
    return;
  }
  if (data.type === 'DISMISS_ALL_NOTIFICATIONS') {
    event.waitUntil(
      self.registration
        .getNotifications()
        .then((list) => {
          for (const n of list) n.close();
        })
        .catch(() => undefined),
    );
    return;
  }
  if (data.type === 'DISMISS_NOTIFICATIONS' && Array.isArray(data.tags)) {
    const tags = data.tags.filter((t) => typeof t === 'string' && t.length > 0 && t.length <= 200);
    if (tags.length === 0) return;
    event.waitUntil(
      Promise.all(
        tags.map((tag) =>
          self.registration
            .getNotifications({ tag })
            .then((list) => {
              for (const n of list) n.close();
            })
            .catch(() => undefined),
        ),
      ),
    );
  }
});

/**
 * Разрешает только относительные same-origin пути (защита от open redirect,
 * `blob:` URL и произвольных внешних переходов).
 */
function resolveSafeTargetUrl(rawUrl) {
  const fallback = new URL('/home', self.location.origin).href;
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return fallback;
  if (rawUrl.startsWith('//') || rawUrl.startsWith('/\\')) return fallback;
  try {
    const target = new URL(rawUrl, self.location.origin);
    if (
      target.origin !== self.location.origin ||
      target.protocol !== self.location.protocol ||
      target.pathname.startsWith('/api/')
    ) {
      return fallback;
    }
    return target.href;
  } catch {
    return fallback;
  }
}

/**
 * Иконка уведомления (#1325): только same-origin URL (аватар отправителя
 * или логотип Nodus). Внешние домены, `javascript:` и `blob:` — логотип.
 */
function resolveSafeIconUrl(rawUrl) {
  const fallback = new URL('/icons/icon-192.png', self.location.origin).href;
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return fallback;
  try {
    const target = new URL(rawUrl, self.location.origin);
    if (target.origin !== self.location.origin || target.protocol !== self.location.protocol) {
      return fallback;
    }
    return target.href;
  } catch {
    return fallback;
  }
}

/** Разбирает входящий Declarative Web Push или плоский JSON с безопасным фолбэком. */
function parsePushPayload(event) {
  const fallback = {
    title: 'Nodus',
    body: 'Новое уведомление',
    url: '/home',
    icon: '/icons/icon-192.png',
    tag: undefined,
    renotify: false,
    silent: false,
    badge: null,
  };
  if (!event.data) return fallback;
  try {
    const raw = event.data.json();
    if (!raw || typeof raw !== 'object') return fallback;
    const notif = raw.notification && typeof raw.notification === 'object' ? raw.notification : raw;
    const data = notif.data && typeof notif.data === 'object' ? notif.data : {};
    const title =
      typeof notif.title === 'string' && notif.title.trim() ? notif.title.trim() : fallback.title;
    const body = typeof notif.body === 'string' ? notif.body : fallback.body;
    const url =
      typeof data.url === 'string'
        ? data.url
        : typeof notif.navigate === 'string'
          ? notif.navigate
          : fallback.url;
    const tag = typeof notif.tag === 'string' && notif.tag ? notif.tag : undefined;
    const icon = resolveSafeIconUrl(typeof notif.icon === 'string' ? notif.icon : fallback.icon);
    const badgeRaw =
      typeof data.badge === 'number'
        ? data.badge
        : typeof notif.app_badge === 'string'
          ? Number.parseInt(notif.app_badge, 10)
          : Number.NaN;
    return {
      title,
      body,
      url,
      icon,
      tag,
      renotify: Boolean(data.renotify),
      silent: Boolean(notif.silent),
      badge: Number.isFinite(badgeRaw) && badgeRaw >= 0 ? badgeRaw : null,
    };
  } catch {
    return fallback;
  }
}

self.addEventListener('push', (event) => {
  const parsed = parsePushPayload(event);
  // Жёсткое правило iOS Safari: каждый push обязан показывать видимое уведомление,
  // иначе WebKit автоматически отзывает подписку устройства.
  // Для Android статус-бара передаём монохромный прозрачный badge (альфа-маска),
  // а icon — аватар отправителя или логотип из payload (#1325): пустой icon
  // заставлял Chrome рисовать серый кружок с буквой домена.
  const showPromise = self.registration.showNotification(parsed.title, {
    body: parsed.body,
    icon: parsed.icon,
    badge: '/icons/badge-96.png',
    lang: 'ru',
    dir: 'ltr',
    tag: parsed.tag,
    renotify: Boolean(parsed.tag && parsed.renotify),
    silent: parsed.silent,
    data: { url: parsed.url },
  });

  const badgePromise =
    parsed.badge !== null && self.navigator && typeof self.navigator.setAppBadge === 'function'
      ? (parsed.badge > 0
          ? self.navigator.setAppBadge(parsed.badge)
          : self.navigator.clearAppBadge()
        ).catch(() => undefined)
      : Promise.resolve();

  event.waitUntil(Promise.all([showPromise, badgePromise]));
});

/** Имя одноразового query-параметра клика по Web Push (#1837). */
const PUSH_OPEN_PARAM = 'nodus_push_open';

/** Добавляет `nodus_push_open=1` к безопасному same-origin URL (#1837). */
function withPushOpenMarker(href) {
  try {
    const parsed = new URL(href);
    parsed.searchParams.set(PUSH_OPEN_PARAM, '1');
    return parsed.href;
  } catch {
    return href;
  }
}

/** Убирает `nodus_push_open` для сравнения текущего URL клиента с целевым адресом (#1837). */
function stripPushOpenMarker(href) {
  try {
    const parsed = new URL(href);
    parsed.searchParams.delete(PUSH_OPEN_PARAM);
    return parsed.href;
  } catch {
    return href;
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = resolveSafeTargetUrl(event.notification.data && event.notification.data.url);
  const markedTargetUrl = withPushOpenMarker(targetUrl);
  const cleanTargetUrl = stripPushOpenMarker(targetUrl);

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // Фильтруем только top-level окна портала, чтобы не навигировать вложенные iframe (напр. ONLYOFFICE).
      for (const client of windowClients) {
        if (client.frameType === 'top-level' && 'focus' in client) {
          return client.focus().then(() => {
            // Если вкладка уже на целевом адресе — не перезагружаем документ: только фокус + PUSH_OPENED (#1837).
            if (stripPushOpenMarker(client.url) === cleanTargetUrl) {
              try {
                client.postMessage({ type: 'PUSH_OPENED' });
              } catch {
                // ignore
              }
              return undefined;
            }
            if ('navigate' in client) {
              return client.navigate(markedTargetUrl).catch(() => undefined);
            }
            try {
              client.postMessage({ type: 'PUSH_OPENED' });
            } catch {
              // ignore
            }
            return undefined;
          });
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(markedTargetUrl);
      }
      return undefined;
    }),
  );
});
