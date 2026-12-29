/**
 * Кросс-вкладочная координация обновления токенов и выхода (W1-06):
 * - `runWithRefreshLock` сериализует `POST /auth/refresh` между вкладками одного браузера
 *   через Web Locks API (`navigator.locks`), с безопасным fallback в средах без него.
 * - `BroadcastChannel('nodus-auth-sync')` мгновенно раздаёт свежий `accessToken` вкладкам
 *   того же аккаунта и гасит соседние вкладки при logout / смене аккаунта.
 *
 * Канал активируется только в браузерном окружении (`typeof window !== 'undefined'`),
 * чтобы не оставлять open handles и утечек между Node-тестами.
 */

export type AuthTabMessage =
  | { type: 'refreshed'; userId: string; accessToken: string }
  | { type: 'admin-mode-changed'; userId: string; accessToken: string }
  | { type: 'logout'; userId: string | null };

const AUTH_CHANNEL_NAME = 'nodus-auth-sync';
const AUTH_REFRESH_LOCK_NAME = 'nodus-auth-refresh';

type AuthChannelListener = (message: AuthTabMessage) => void;

let channel: BroadcastChannel | null = null;
const listeners = new Set<AuthChannelListener>();

function ensureChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel !== 'function') {
    return null;
  }
  if (!channel) {
    try {
      channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data as Partial<AuthTabMessage> | null;
        if (!data || typeof data !== 'object') return;
        if (
          (data.type === 'refreshed' || data.type === 'admin-mode-changed') &&
          typeof data.userId === 'string' &&
          typeof data.accessToken === 'string'
        ) {
          for (const listener of listeners) {
            listener({ type: data.type, userId: data.userId, accessToken: data.accessToken });
          }
        } else if (data.type === 'logout') {
          const userId = typeof data.userId === 'string' ? data.userId : null;
          for (const listener of listeners) {
            listener({ type: 'logout', userId });
          }
        }
      };
    } catch {
      return null;
    }
  }
  return channel;
}

/** Подписка стора на события соседних вкладок; возвращает отписку. */
export function subscribeAuthTabSync(listener: AuthChannelListener): () => void {
  listeners.add(listener);
  ensureChannel();
  return () => {
    listeners.delete(listener);
  };
}

/** Уведомляет соседние вкладки о свежем access-токене или выходе. */
export function broadcastAuthTabMessage(message: AuthTabMessage): void {
  const ch = ensureChannel();
  if (!ch) return;
  try {
    ch.postMessage(message);
  } catch {
    // Закрытый или недоступный канал не должен срывать auth-операцию.
  }
}

/** Сбрасывает и закрывает кэшированный BroadcastChannel (для изоляции unit-тестов). */
export function resetAuthTabSyncChannel(): void {
  if (channel) {
    try {
      channel.close();
    } catch {
      // Игнорируем ошибку закрытия заглушек.
    }
    channel = null;
  }
}

/** Выполняет `fn` под кросс-вкладочной блокировкой `navigator.locks` (если доступна).
 *  При отказе самого `locks.request` (напр. `SecurityError` в WebView2/iframe) безопасно откатывается на `fn()`. */
export async function runWithRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks =
    typeof window !== 'undefined'
      ? (
          globalThis.navigator as {
            locks?: { request: <R>(name: string, cb: () => Promise<R>) => Promise<R> };
          }
        )?.locks
      : undefined;
  if (!locks || typeof locks.request !== 'function') {
    return fn();
  }
  let entered = false;
  try {
    return await locks.request(AUTH_REFRESH_LOCK_NAME, () => {
      entered = true;
      return fn();
    });
  } catch (error) {
    if (!entered) {
      return fn();
    }
    throw error;
  }
}
