import type { PushVapidConfig } from '@nodus/contracts';

import { api } from '../api-client.js';
import { isDesktopShell } from '../desktop/desktop-bridge.js';
import { isIosDevice, isStandalonePwa } from './pwa-install.js';

/** Статус поддержки Web Push на текущем устройстве. */
export type WebPushSupport = 'supported' | 'ios-needs-install' | 'unsupported';

/** Результат попытки включения push-уведомлений. */
export type EnableWebPushResult = 'enabled' | 'denied' | 'disabled-on-server' | 'unsupported';

/** Преобразует публичный VAPID-ключ (base64url) в `Uint8Array` для `pushManager.subscribe`. */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

/** Определяет поддержку Web Push с учётом требования iOS (только установленное PWA). */
export function getWebPushSupport(): WebPushSupport {
  if (typeof window === 'undefined' || isDesktopShell()) return 'unsupported';
  if (isIosDevice() && !isStandalonePwa()) return 'ios-needs-install';
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    return 'unsupported';
  }
  return 'supported';
}

/** Короткая читаемая подпись устройства для списка подключённых подписок. */
export function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Браузер';
  const ua = navigator.userAgent;
  const os = /iPhone|iPad|iPod/i.test(ua)
    ? 'iPhone'
    : /Android/i.test(ua)
      ? 'Android'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS X/i.test(ua)
          ? 'macOS'
          : 'Устройство';
  const browser = /YaBrowser/i.test(ua)
    ? 'Яндекс.Браузер'
    : /Edg/i.test(ua)
      ? 'Edge'
      : /Chrome|CriOS/i.test(ua)
        ? 'Chrome'
        : /Firefox|FxiOS/i.test(ua)
          ? 'Firefox'
          : /Safari/i.test(ua)
            ? 'Safari'
            : 'Браузер';
  return `${os} · ${browser}`;
}

/** Запрашивает публичный VAPID-ключ и доступность Web Push на сервере. */
export async function fetchWebPushConfig(): Promise<PushVapidConfig> {
  try {
    return await api<PushVapidConfig>('/notifications/push/vapid-key');
  } catch {
    return { enabled: false, publicKey: null };
  }
}

/** Возвращает активную браузерную подписку, если Service Worker готов. */
export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (getWebPushSupport() !== 'supported') return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** Отправляет текущую подписку браузера на сервер. */
async function sendSubscriptionToServer(sub: PushSubscription): Promise<void> {
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!sub.endpoint || !p256dh || !auth) {
    throw new Error('Браузер вернул неполные ключи подписки Web Push');
  }
  await api('/notifications/push/subscriptions', {
    method: 'POST',
    body: {
      endpoint: sub.endpoint,
      keys: { p256dh, auth },
      userAgent: detectDeviceLabel(),
    },
  });
}

/**
 * Включает push-уведомления на текущем устройстве (#1283).
 * Вызывается строго в обработчике клика пользователя (требование Safari iOS и Chrome).
 */
export async function enableWebPush(
  prefetchedConfig?: PushVapidConfig,
): Promise<EnableWebPushResult> {
  if (getWebPushSupport() !== 'supported') return 'unsupported';

  // Сначала запрашиваем разрешение прямо в user gesture (иначе Safari iOS может отклонить).
  const permission =
    Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';

  const config = prefetchedConfig ?? (await fetchWebPushConfig());
  if (!config.enabled || !config.publicKey) return 'disabled-on-server';

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(config.publicKey),
    });
  }
  await sendSubscriptionToServer(sub);
  return 'enabled';
}

/** Отключает push-уведомления на устройстве и удаляет подписку на сервере. */
export async function disableWebPush(): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  try {
    await api('/notifications/push/subscriptions', {
      method: 'DELETE',
      body: { endpoint },
    });
  } catch {
    // Даже при недоступности сети снимаем локальную подписку браузера.
  }
  try {
    await sub.unsubscribe();
  } catch {
    /* игнорируем ошибку локальной отписки */
  }
}

/**
 * Снимает только локальную push-подписку браузера без запроса к API:
 * вызывается при пассивном истечении сессии (401), чтобы на общем устройстве
 * браузер не принимал чужие уведомления до входа следующего сотрудника (#1283).
 */
export async function unsubscribeLocalWebPush(): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  try {
    await sub.unsubscribe();
  } catch {
    /* игнорируем ошибку локальной отписки */
  }
}

/**
 * Тихая синхронизация уже существующей подписки после входа в портал:
 * перепривязывает `endpoint` устройства к текущему сотруднику, если разрешение уже выдано.
 */
export async function syncExistingWebPush(): Promise<void> {
  if (getWebPushSupport() !== 'supported') return;
  if (Notification.permission !== 'granted') return;
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const config = await fetchWebPushConfig();
  if (!config.enabled) return;
  try {
    await sendSubscriptionToServer(sub);
  } catch {
    /* тихая фоновая синхронизация — не мешаем работе пользователя */
  }
}
