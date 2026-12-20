import type { PushSubscriptionSummary, PushVapidConfig } from '@nodus/contracts';

import { api } from '../api-client.js';
import { isDesktopShell } from '../desktop/desktop-bridge.js';
import { registerSessionReset } from '../session-reset.js';
import { isIosDevice, isStandalonePwa } from './pwa-install.js';
import { safeLocalGet, safeLocalRemove, safeLocalSet } from './safe-storage.js';

/** Ключ локальной привязки текущего браузерного endpoint к серверному `id` подписки (W16-24). */
const CURRENT_SUB_ID_KEY = 'nodus-web-push-sub-id';

/** Сохраняет соответствие текущего endpoint → серверный id подписки. */
function rememberCurrentSubscriptionId(endpoint: string, id: string): void {
  safeLocalSet(CURRENT_SUB_ID_KEY, JSON.stringify({ endpoint, id }));
}

/** Возвращает сохранённый серверный id подписки для указанного endpoint (или `null`). */
export function getRememberedSubscriptionId(endpoint: string): string | null {
  const raw = safeLocalGet(CURRENT_SUB_ID_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { endpoint?: unknown; id?: unknown };
    if (parsed.endpoint === endpoint && typeof parsed.id === 'string' && parsed.id.length > 0) {
      return parsed.id;
    }
  } catch {
    // Повреждённая запись в хранилище игнорируется.
  }
  return null;
}

/** Очищает локальную привязку серверного id подписки. */
function clearRememberedSubscriptionId(): void {
  safeLocalRemove(CURRENT_SUB_ID_KEY);
}

registerSessionReset(() => {
  clearRememberedSubscriptionId();
});

/** Сравнивает `applicationServerKey` существующей браузерной подписки с актуальным VAPID-ключом (W16-24). */
function hasMatchingVapidKey(
  existingKey: ArrayBuffer | null | undefined,
  expectedKey: Uint8Array,
): boolean {
  if (!existingKey) return true;
  const current = new Uint8Array(existingKey);
  if (current.length !== expectedKey.length) return false;
  for (let i = 0; i < current.length; i += 1) {
    if (current[i] !== expectedKey[i]) return false;
  }
  return true;
}

/** Предельное время ожидания Service Worker / сетевой отписки, чтобы `logout()` никогда не зависал. */
const PUSH_OP_TIMEOUT_MS = 2500;
/** Предельное время ожидания активации Service Worker при явном включении push пользователем. */
const PUSH_ENABLE_SW_TIMEOUT_MS = 5000;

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

/** Ограничивает промис таймаутом и возвращает `fallback`, не оставляя висячего таймера. */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Возвращает активную регистрацию Service Worker без бесконечного ожидания:
 * `navigator.serviceWorker.ready` по спецификации никогда не резолвится, если SW не зарегистрирован
 * (например, на `vite dev`, `live-stack --dev` или в приватной вкладке), что вешало бы `logout()`.
 */
async function getActiveServiceWorkerRegistration(
  timeoutMs = PUSH_OP_TIMEOUT_MS,
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  const sw = navigator.serviceWorker;
  if (typeof sw.getRegistration !== 'function') return null;
  try {
    const reg = await withTimeout(sw.getRegistration(), timeoutMs, undefined);
    if (!reg) return null;
    if (reg.active) return reg;
    // SW уже зарегистрирован и устанавливается/ожидает активации — ждём ограниченное время.
    if (reg.installing || reg.waiting) {
      return await withTimeout(sw.ready, timeoutMs, null);
    }
    return null;
  } catch {
    return null;
  }
}

/** Запрашивает публичный VAPID-ключ и доступность Web Push на сервере. */
export async function fetchWebPushConfig(): Promise<PushVapidConfig> {
  try {
    return await api<PushVapidConfig>('/notifications/push/vapid-key');
  } catch {
    return { enabled: false, publicKey: null };
  }
}

/** Возвращает список подключённых к Web Push устройств текущего пользователя. */
export async function listWebPushSubscriptions(): Promise<PushSubscriptionSummary[]> {
  try {
    const res = await api<{ items: PushSubscriptionSummary[] }>(
      '/notifications/push/subscriptions',
    );
    return Array.isArray(res.items) ? res.items : [];
  } catch {
    return [];
  }
}

/** Удалённо отзывает Web Push подписку выбранного устройства по её идентификатору. */
export async function revokeWebPushSubscription(id: string): Promise<void> {
  await api(`/notifications/push/subscriptions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/** Возвращает активную браузерную подписку, если Service Worker зарегистрирован и активен. */
export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (getWebPushSupport() !== 'supported') return null;
  try {
    const reg = await getActiveServiceWorkerRegistration(PUSH_OP_TIMEOUT_MS);
    if (!reg) return null;
    return await withTimeout(reg.pushManager.getSubscription(), PUSH_OP_TIMEOUT_MS, null);
  } catch {
    return null;
  }
}

/** Отправляет текущую подписку браузера на сервер и запоминает её серверный id (W16-24). */
async function sendSubscriptionToServer(
  sub: PushSubscription,
): Promise<PushSubscriptionSummary | undefined> {
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!sub.endpoint || !p256dh || !auth) {
    throw new Error('Браузер вернул неполные ключи подписки Web Push');
  }
  const saved = await api<PushSubscriptionSummary>('/notifications/push/subscriptions', {
    method: 'POST',
    body: {
      endpoint: sub.endpoint,
      keys: { p256dh, auth },
      userAgent: detectDeviceLabel(),
    },
  });
  if (saved?.id) {
    rememberCurrentSubscriptionId(sub.endpoint, saved.id);
  }
  return saved;
}

/**
 * Включает push-уведомления на текущем устройстве (#1283, W16-24).
 * Вызывается строго в обработчике клика пользователя (требование Safari iOS и Chrome).
 * При ротации VAPID-ключа переподписывается с новым ключом; при сбое сохранения на сервере
 * откатывает свежесозданную локальную подписку браузера, чтобы UI не расходился с сервером.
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

  const reg = await getActiveServiceWorkerRegistration(PUSH_ENABLE_SW_TIMEOUT_MS);
  if (!reg) return 'unsupported';
  const expectedKey = urlBase64ToUint8Array(config.publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !hasMatchingVapidKey(sub.options?.applicationServerKey, expectedKey)) {
    await sub.unsubscribe().catch(() => false);
    clearRememberedSubscriptionId();
    sub = null;
  }
  let createdLocally = false;
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: expectedKey,
    });
    createdLocally = true;
  }
  try {
    await sendSubscriptionToServer(sub);
  } catch (error) {
    if (createdLocally) {
      await sub.unsubscribe().catch(() => false);
      clearRememberedSubscriptionId();
    }
    throw error;
  }
  return 'enabled';
}

/** Отключает push-уведомления на устройстве и удаляет подписку на сервере (с таймаутом для `logout`). */
export async function disableWebPush(): Promise<void> {
  clearRememberedSubscriptionId();
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  try {
    await withTimeout(
      api('/notifications/push/subscriptions', {
        method: 'DELETE',
        body: { endpoint },
      }).catch(() => undefined),
      PUSH_OP_TIMEOUT_MS,
      undefined,
    );
  } catch {
    // Даже при недоступности сети снимаем локальную подписку браузера.
  }
  try {
    await withTimeout(
      sub.unsubscribe().catch(() => false),
      PUSH_OP_TIMEOUT_MS,
      false,
    );
  } catch {
    /* игнорируем ошибку локальной отписки */
  }
}

/**
 * Снимает только локальную push-подписку браузера без запроса к API:
 * вызывается при пассивном истечении сессии (401), смене аккаунта по cookie
 * или отзыве текущего устройства из списка (W16-23, W16-24).
 */
export async function unsubscribeLocalWebPush(): Promise<void> {
  clearRememberedSubscriptionId();
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  try {
    await withTimeout(
      sub.unsubscribe().catch(() => false),
      PUSH_OP_TIMEOUT_MS,
      false,
    );
  } catch {
    /* игнорируем ошибку локальной отписки */
  }
}

/**
 * Тихая синхронизация уже существующей подписки после входа в портал:
 * перепривязывает `endpoint` устройства к текущему сотруднику, если разрешение уже выдано,
 * и переподписывается при ротации серверного VAPID-ключа (W16-24).
 */
export async function syncExistingWebPush(): Promise<void> {
  if (getWebPushSupport() !== 'supported') return;
  if (Notification.permission !== 'granted') return;
  const reg = await getActiveServiceWorkerRegistration(PUSH_OP_TIMEOUT_MS);
  if (!reg) return;
  let sub = await withTimeout(reg.pushManager.getSubscription(), PUSH_OP_TIMEOUT_MS, null);
  if (!sub) return;
  const config = await fetchWebPushConfig();
  if (!config.enabled || !config.publicKey) return;
  try {
    const expectedKey = urlBase64ToUint8Array(config.publicKey);
    if (!hasMatchingVapidKey(sub.options?.applicationServerKey, expectedKey)) {
      await sub.unsubscribe().catch(() => false);
      clearRememberedSubscriptionId();
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey,
      });
    }
    await sendSubscriptionToServer(sub);
  } catch {
    /* тихая фоновая синхронизация — не мешаем работе пользователя */
  }
}
