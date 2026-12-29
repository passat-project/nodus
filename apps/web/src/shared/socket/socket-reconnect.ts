/**
 * Реестр подписчиков (пере)подключения WS (#1038): socket-client зовёт
 * notifySocketReconnect() из connect-хендлера (первый коннект и каждый
 * реконнект). Потребители подписываются без доступа к самому сокету —
 * фича portal-update сверяет версию сборки, когда backend уже свежий.
 */
export type SocketReconnectListener = () => void;

const listeners = new Set<SocketReconnectListener>();

/** Подписка; возврат — отписка (идемпотентна, вызывается на unmount хоста). */
export function registerSocketReconnectListener(listener: SocketReconnectListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Вызов всех подписчиков — из хендлера 'connect' socket-client. Слушатель
 *  изолирован: его исключение не обрывает ни остальных, ни хендлер сокета. */
export function notifySocketReconnect(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      console.warn('[socket-reconnect] слушатель бросил исключение', error);
    }
  }
}

/**
 * Подписка на `window` `'offline'`/`'online'` (#1622): при коротком обрыве сети
 * (< pingTimeout) WebSocket часто остаётся в half-open состоянии (`connected === true`),
 * но серверные пакеты потеряны на 25–45 с. При выходе из офлайна перезапускаем
 * half-open сокет (`disconnect` → `connect`) и вызываем `onBackOnline` для догона.
 */
export function bindWindowOnlineReconnect(
  client: { connected: boolean; connect(): unknown; disconnect(): unknown },
  isCurrent: () => boolean,
  onBackOnline: () => void,
): (() => void) | null {
  if (typeof window === 'undefined') return null;
  let sawOffline = false;
  const onOffline = (): void => {
    if (isCurrent()) sawOffline = true;
  };
  const onOnline = (): void => {
    if (!isCurrent()) return;
    const wasOffline = sawOffline;
    sawOffline = false;
    if (wasOffline && client.connected) {
      client.disconnect();
      client.connect();
    } else if (!client.connected) {
      client.connect();
    }
    onBackOnline();
  };
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  return () => {
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
  };
}

/** Вычисляет задержку экспоненциального ретрая WS с джиттером ±25% и half-open cooldown (W1-03). */
export function computeWsRetryDelay(
  attempt: number,
  maxAttempts: number,
  baseMs: number,
  maxMs: number,
  cooldownMs: number,
): number {
  const isCooldown = attempt >= maxAttempts;
  const base = isCooldown ? cooldownMs : Math.min(baseMs * 2 ** attempt, maxMs);
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

/** Создаёт типизированный менеджер одного отменяемого таймера для `socket-client`. */
export function createTimerSlot() {
  let id: ReturnType<typeof setTimeout> | null = null;
  return {
    get active(): boolean {
      return id !== null;
    },
    clear(): void {
      if (id !== null) clearTimeout(id);
      id = null;
    },
    set(fn: () => void, ms: number): void {
      if (id !== null) clearTimeout(id);
      id = setTimeout(() => {
        id = null;
        fn();
      }, ms);
    },
  };
}
