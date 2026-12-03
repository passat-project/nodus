import { REALTIME_EVENTS } from '@nodus/contracts';

import { isPresenceActive, subscribeAttention } from '../attention/attention-store.js';

/** Интервал heartbeat-подтверждения активности на gateway, пока пользователь активен (#772). */
export const PRESENCE_HEARTBEAT_MS = 60_000;

/** Минимальный интерфейс сокета, нужный репортеру присутствия. */
export interface PresenceSocketLike {
  readonly connected: boolean;
  emit(event: string, payload: { active: boolean }): unknown;
}

/** Опции фабрики репортера (переопределяются в тестах для детерминизма). */
export interface PresenceReporterOptions {
  /** Интервал heartbeat-тиков в миллисекундах (по умолчанию 60 с). */
  heartbeatMs?: number;
  /** Источник текущего флага присутствия (по умолчанию `isPresenceActive`). */
  isActive?: () => boolean;
  /** Подписка на переходы модели внимания (по умолчанию `subscribeAttention`). */
  subscribe?: (listener: () => void) => () => void;
}

/** Публичный контроллер жизненного цикла репортера присутствия. */
export interface PresenceReporter {
  /** Вызывается на каждом `'connect'` сокета: отправляет актуальное состояние и запускает heartbeat. */
  onConnect(): void;
  /** Вызывается на `'disconnect'` сокета: гасит heartbeat и сбрасывает последний отправленный флаг. */
  onDisconnect(): void;
  /** Полная остановка при уничтожении сокета: гасит heartbeat и отписывается от модели внимания. */
  dispose(): void;
}

/**
 * Репортер активности присутствия (#772): связывает локальную модель внимания
 * (`attention-store`) с WS-gateway через событие `presence.activity`.
 *
 * - На `connect` сразу отправляет текущее `isPresenceActive()` (даже если вкладка в фоне).
 * - На переход `presenceActive` немедленно шлёт `active: true/false` (без дублей при
 *   истечении 30-секундного `userActive`, когда `presenceActive` не менялся).
 * - Пока `presenceActive === true` и сокет подключён, шлёт heartbeat раз в 60 с, чтобы
 *   продлевать `lastActiveAt` на сервере (порог gateway — 5 мин).
 */
export function createPresenceReporter(
  socket: PresenceSocketLike,
  options: PresenceReporterOptions = {},
): PresenceReporter {
  const heartbeatMs = options.heartbeatMs ?? PRESENCE_HEARTBEAT_MS;
  const readActive = options.isActive ?? (() => isPresenceActive());
  const subscribe = options.subscribe ?? subscribeAttention;

  let disposed = false;
  let lastSentActive: boolean | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  /** Останавливает периодический heartbeat. */
  function stopHeartbeat(): void {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  /** Запускает периодический heartbeat, пока пользователь остаётся активным. */
  function startHeartbeat(): void {
    if (heartbeatTimer !== null || heartbeatMs <= 0) return;
    heartbeatTimer = setInterval(() => {
      if (disposed || !socket.connected) {
        stopHeartbeat();
        return;
      }
      const active = readActive();
      if (active) {
        lastSentActive = true;
        socket.emit(REALTIME_EVENTS.PRESENCE_ACTIVITY, { active: true });
      } else {
        if (lastSentActive !== false) {
          lastSentActive = false;
          socket.emit(REALTIME_EVENTS.PRESENCE_ACTIVITY, { active: false });
        }
        stopHeartbeat();
      }
    }, heartbeatMs);
  }

  /** Отправляет текущее состояние при смене флага (или принудительно на connect). */
  function sync(force: boolean): void {
    if (disposed || !socket.connected) {
      stopHeartbeat();
      return;
    }
    const active = readActive();
    if (!force && active === lastSentActive) {
      return;
    }
    lastSentActive = active;
    socket.emit(REALTIME_EVENTS.PRESENCE_ACTIVITY, { active });
    if (active) {
      startHeartbeat();
    } else {
      stopHeartbeat();
    }
  }

  const unsubscribe = subscribe(() => {
    sync(false);
  });

  return {
    onConnect() {
      if (disposed) return;
      lastSentActive = null;
      sync(true);
    },
    onDisconnect() {
      stopHeartbeat();
      lastSentActive = null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopHeartbeat();
      unsubscribe();
      lastSentActive = null;
    },
  };
}
