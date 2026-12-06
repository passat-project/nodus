/* global self */
/*
 * Минимальный безопасный Service Worker для устанавливаемого PWA Nodus (#1283).
 *
 * Осознанно НЕ регистрирует обработчик `fetch`:
 * - Chromium (108+/2024–2026) и Safari не требуют `fetch` handler для установки
 *   PWA и WebAPK (а пустой `fetch` лишь замедляет каждую навигацию);
 * - отсутствие кэширования `/api/`, `/version.json` и ассетов гарантирует 100%
 *   свежесть данных, штатную работу детекта обновлений портала и 0 конфликтов
 *   с ONLYOFFICE и `mockServiceWorker.js`.
 *
 * Задел под Фазу 3 (Web Push): безопасная обработка клика по уведомлению
 * с жёсткой проверкой same-origin.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/**
 * Разрешает только относительные same-origin пути (защита от open redirect,
 * `blob:` URL и произвольных внешних переходов).
 */
function resolveSafeTargetUrl(rawUrl) {
  const fallback = new URL('/home', self.location.origin).href;
  if (
    typeof rawUrl !== 'string' ||
    !rawUrl.startsWith('/') ||
    rawUrl.startsWith('//') ||
    rawUrl.startsWith('/\\')
  ) {
    return fallback;
  }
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

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = resolveSafeTargetUrl(event.notification.data && event.notification.data.url);

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // Фильтруем только top-level окна портала, чтобы не навигировать вложенные iframe (напр. ONLYOFFICE).
      for (const client of windowClients) {
        if (client.frameType === 'top-level' && 'focus' in client) {
          return client.focus().then(() => {
            if ('navigate' in client && client.url !== targetUrl) {
              return client.navigate(targetUrl).catch(() => undefined);
            }
            return undefined;
          });
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
