import type { QueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';

import { isDomainMocked } from '../api/api-mock-config.js';
import { isPresenceActive } from '../attention/attention-store.js';
import { useAuthStore } from '../auth-store.js';
import { registerSessionReset } from '../session-reset.js';
import { createPresenceReporter, type PresenceReporter } from './presence-reporter.js';
import { usePresenceStore } from './presence-store.js';
import {
  bindSocketDataListeners,
  invalidateAfterOnline,
  invalidateAfterReconnect,
  invalidateAfterRoleAccessChanged,
} from './socket-data-listeners.js';
import { createRealtimeInvalidator, type RealtimeInvalidator } from './socket-invalidation.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';
import { bindWindowOnlineReconnect } from './socket-reconnect.js';
import {
  joinConversationRoom,
  leaveConversationRoom,
  rejoinAllConversations,
  rejoinConversationRoom,
  resetConversationRooms,
} from './socket-rooms.js';
import { useSocketStatusStore } from './socket-status-store.js';
import { useTypingStore } from './typing-store.js';
import { wsDebugLog } from './ws-debug.js';

/**
 * Единственное WS-соединение приложения (#104): подключается после логина,
 * пока домен chat живой (мок-режим чата — без сокета, там нет живых данных).
 * Обработчики регистрируются ДО коннекта: первый батч пакетов (presence-
 * snapshot) приезжает вместе с CONNECT и диспатчится немедленно.
 * Состояние сокета тихое (без UI-индикаторов); отладка — `?wsdebug=1`
 * (точка-индикатор + console-журнал, раунд 2 #104).
 */

export { DOMAIN_EVENTS };

let socket: Socket | null = null;
/** Идентификатор владельца текущего WS-соединения (защита от утечки сессии A→B, W1-01). */
let socketUserId: string | null = null;
/** Инвалидатор доменных событий (батчер + локальное применение, раунд 3). */
let invalidator: RealtimeInvalidator | null = null;
/** Репортер клиентской активности присутствия (#772). */
let presenceReporter: PresenceReporter | null = null;

/** Транспортный фолбэк уже включался (revert делаем один раз за сессию). */
let revertedToClassicUpgrade = false;
/** Был ли хотя бы один успешный `connect` в текущей сессии (PERF-14). */
let hasConnectedOnce = false;
/** Таймер случайного джиттера реконнект-инвалидаций (против шторма 170 клиентов, #1431). */
let reconnectSyncTimer: ReturnType<typeof setTimeout> | null = null;
const RECONNECT_JITTER_MAX_MS = 6_000;
/** Таймер случайного джиттера при auth:reauth (смена прав роли у отдела, #1431). */
let reauthTimer: ReturnType<typeof setTimeout> | null = null;
const REAUTH_JITTER_MIN_MS = 1_000;
const REAUTH_JITTER_MAX_MS = 3_000;
/** Снятие слушателей `window` `'offline'`/`'online'` (перезапуск half-open WS и догон, #1622). */
let onlineCleanup: (() => void) | null = null;
/** Отписка от обновлений `accessToken` в `useAuthStore` (восстановление после circuit breaker). */
let authTokenUnsubscribe: (() => void) | null = null;
/** Токен, переданный в последнем WS-хендшейке (защита от лишнего `/auth/refresh` на 2+ вкладках). */
let lastHandshakeToken: string | null = null;
/** Флаг собственного `tryRefresh()` в полёте (исключает синхронный рекурсивный сброс backoff). */
let isSocketRefreshing = false;
/** Разрешена одна попытка `tryRefresh()` на цикл half-open cooldown (восстановление после долгого простоя). */
let halfOpenRefreshed = false;

function clearReconnectSync(): void {
  if (reconnectSyncTimer !== null) clearTimeout(reconnectSyncTimer);
  reconnectSyncTimer = null;
}

function clearReauthTimer(): void {
  if (reauthTimer !== null) clearTimeout(reauthTimer);
  reauthTimer = null;
}

/** Повтор хендшейка, когда refresh не удался, а сессия жива (сервер
 *  недоступен / 429): экспонента 1 → 30 с, сброс на успешном connect. */
let authRetryTimer: ReturnType<typeof setTimeout> | null = null;
let authRetryAttempt = 0;
const AUTH_RETRY_BASE_MS = 1_000;
const AUTH_RETRY_MAX_MS = 30_000;
/** Circuit breaker: после 8 подряд неудачных попыток переходим в редкий half-open интервал 90 с (W1-03). */
const AUTH_RETRY_MAX_ATTEMPTS = 8;
const AUTH_RETRY_COOLDOWN_MS = 90_000;

function clearAuthRetry(): void {
  if (authRetryTimer !== null) clearTimeout(authRetryTimer);
  authRetryTimer = null;
}

export const getChatSocket = (): Socket | null => socket;

export function connectChatSocket(queryClient: QueryClient): void {
  if (isDomainMocked('chat')) return;
  const currentUserId = useAuthStore.getState().user?.id ?? null;
  if (socket !== null) {
    // Сменился аккаунт — принудительно закрываем сокет прежнего пользователя (W1-01).
    if (socketUserId === currentUserId) return;
    disconnectChatSocket();
  }
  const client = io({
    // Тот же origin: vite dev / nginx проксируют /socket.io на gateway.
    // Websocket-first (раунд 2 #104): без предварительного polling-хендшейка —
    // минус круг запросов через прокси до первого события.
    transports: ['websocket', 'polling'],
    // Размазываем переподключения при обрыве шлюза (#1431).
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 10_000,
    randomizationFactor: 0.7,
    auth: (cb) => {
      const token = useAuthStore.getState().accessToken;
      lastHandshakeToken = token;
      // Передаём актуальную активность прямо в хендшейке, чтобы реконнект `away`-клиента
      // не вызывал кратковременную вспышку `online` у коллег (#1844).
      cb({ token, presenceActive: isPresenceActive() });
    },
  });
  socket = client;
  socketUserId = currentUserId;
  invalidator = createRealtimeInvalidator(queryClient);
  presenceReporter = createPresenceReporter(client);
  const status = useSocketStatusStore.getState();

  /** Планирует джиттерованную синхронизацию кэша (сбрасывает предыдущий таймер, исключая залп и двойную волну). */
  const scheduleReconnectSync = (sync: () => void) => {
    clearReconnectSync();
    const delay = Math.floor(Math.random() * RECONNECT_JITTER_MAX_MS);
    reconnectSyncTimer = setTimeout(() => {
      reconnectSyncTimer = null;
      if (socket !== client) return;
      sync();
    }, delay);
  };

  // Выход из кратковременного офлайна (`window` `'offline'` → `'online'`, #1622):
  // сбрасываем backoff, перезапускаем half-open WS и планируем джиттерованный догон (снимается при `'connect'`).
  onlineCleanup = bindWindowOnlineReconnect(
    client,
    () => socket === client,
    () => {
      authRetryAttempt = 0;
      clearAuthRetry();
      scheduleReconnectSync(() => invalidateAfterOnline(queryClient));
    },
  );
  // Внешнее обновление `accessToken` (HTTP-клиент / другая вкладка) будит WS из cooldown,
  // но не сбрасывает `authRetryAttempt` до фактического `connect` и не срывает свой refresh/reauthTimer.
  authTokenUnsubscribe =
    useAuthStore.subscribe?.((state, prev) => {
      if (
        socket === client &&
        authRetryAttempt >= AUTH_RETRY_MAX_ATTEMPTS &&
        reauthTimer === null &&
        !isSocketRefreshing &&
        state.status === 'authenticated' &&
        state.user?.id === socketUserId &&
        state.accessToken !== null &&
        state.accessToken !== prev.accessToken &&
        state.accessToken !== lastHandshakeToken &&
        !client.connected
      ) {
        halfOpenRefreshed = false;
        clearAuthRetry();
        client.connect();
      }
    }) ?? null;

  let pendingReauthReason: string | null = null;

  client.on('connect', () => {
    if (socket !== client) return;
    pendingReauthReason = null;
    halfOpenRefreshed = false;
    status.setConnected(true);
    clearAuthRetry();
    authRetryAttempt = 0;
    presenceReporter?.onConnect();
    wsDebugLog('connect', 'transport:', client.io.engine.transport.name);
    client.io.engine.once('upgrade', () => {
      wsDebugLog('upgrade →', client.io.engine.transport.name);
    });
    // Reconnect (PERF-14): при первом старте SPA кэш и так грузится сам —
    // делаем только join бесед; при реальном переподключении после обрыва
    // сглаживаем рефечи случайным джиттером (0–1.5 с) и точечным списком бесед.
    const isReconnect = hasConnectedOnce;
    hasConnectedOnce = true;
    invalidator?.flush();
    rejoinAllConversations(getChatSocket);
    if (isReconnect) {
      scheduleReconnectSync(() => invalidateAfterReconnect(queryClient));
    }
  });
  // SEC-06 / SEC-18: сервер уведомил о смене прав или ротации пароля перед разрывом —
  // пробуем прозрачный refresh и переподключение (отозванные сессии уйдут на экран входа).
  client.on('auth:reauth', (payload?: { reason?: unknown }) => {
    pendingReauthReason = typeof payload?.reason === 'string' ? payload.reason : 'unknown';
  });
  // Жёсткий отзыв доступа (деактивация, отзыв сессий, сброс пароля): сервер уже
  // закрыл сессию — локально выходим и сбрасываем карточки/таймеры без попытки refresh.
  client.on('auth:revoked', () => {
    pendingReauthReason = null;
    clearReauthTimer();
    if (socket !== client) return;
    useAuthStore.getState().forceLogout();
  });
  /** Повтор хендшейка с экспонентой, джиттером ±25% и half-open cooldown после потолка (W1-03, #1431). */
  const scheduleRetry = (allowHalfOpen = true) => {
    if (authRetryTimer !== null) return;
    const isCooldown = authRetryAttempt >= AUTH_RETRY_MAX_ATTEMPTS;
    if (isCooldown && !allowHalfOpen) return;
    const base = isCooldown
      ? AUTH_RETRY_COOLDOWN_MS
      : Math.min(AUTH_RETRY_BASE_MS * 2 ** authRetryAttempt, AUTH_RETRY_MAX_MS);
    const delay = Math.round(base * (0.75 + Math.random() * 0.5));
    if (!isCooldown) authRetryAttempt += 1;
    authRetryTimer = setTimeout(() => {
      authRetryTimer = null;
      if (socket === client && useAuthStore.getState().status === 'authenticated') {
        client.connect();
      }
    }, delay);
  };
  /** Обновляет токен только если он не успел смениться после последнего хендшейка. */
  const refreshAndReconnect = (onSuccess?: () => void, immediateConnect = false) => {
    const reconnectNowOrBackoff = () => {
      if (immediateConnect || authRetryAttempt === 0) {
        if (authRetryAttempt === 0) authRetryAttempt = 1;
        client.connect();
      } else {
        scheduleRetry();
      }
      onSuccess?.();
    };
    const currentToken = useAuthStore.getState().accessToken;
    if (currentToken !== null && currentToken !== lastHandshakeToken) {
      reconnectNowOrBackoff();
      return;
    }
    isSocketRefreshing = true;
    void useAuthStore
      .getState()
      .tryRefresh()
      .then((refreshed) => {
        if (socket !== client) return;
        if (refreshed) {
          reconnectNowOrBackoff();
        } else if (useAuthStore.getState().status === 'authenticated') {
          halfOpenRefreshed = false;
          scheduleRetry();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        isSocketRefreshing = false;
      });
  };
  client.on('disconnect', (reason) => {
    clearReconnectSync();
    status.setConnected(false);
    presenceReporter?.onDisconnect();
    wsDebugLog('disconnect:', reason);
    if (reason === 'io server disconnect' && pendingReauthReason !== null) {
      const reauthReason = pendingReauthReason;
      pendingReauthReason = null;
      clearReauthTimer();
      // Джиттер при массовом auth:reauth (#1431): минимум 1 с для смены прав/пароля (новая секунда iat, W1-03).
      const minDelay =
        reauthReason === 'role_access_changed' || reauthReason === 'password_changed'
          ? REAUTH_JITTER_MIN_MS
          : 0;
      const reauthDelay = minDelay + Math.floor(Math.random() * REAUTH_JITTER_MAX_MS);
      reauthTimer = setTimeout(() => {
        reauthTimer = null;
        if (socket !== client) return;
        refreshAndReconnect(() => {
          // После смены прав роли перечитываем `/auth/me` и точечно инвалидируем зависимые кэши (#1639).
          if (reauthReason === 'role_access_changed') {
            const refreshMe = useAuthStore.getState().refreshMe;
            void (refreshMe ? refreshMe() : Promise.resolve()).then(() => {
              if (socket !== client) return;
              invalidateAfterRoleAccessChanged(queryClient);
            });
          }
        });
      }, reauthDelay);
    } else {
      pendingReauthReason = null;
    }
  });

  client.on('connect_error', (error: Error) => {
    status.setConnected(false);
    wsDebugLog('connect_error:', error.message, (error as { description?: unknown }).description);
    if (error.message === 'unauthorized') {
      if (authRetryAttempt >= AUTH_RETRY_MAX_ATTEMPTS) {
        // На half-open пробе после долгого простоя пробуем один раз обновить протухший JWT.
        if (!halfOpenRefreshed) {
          halfOpenRefreshed = true;
          refreshAndReconnect(undefined, true);
        } else {
          halfOpenRefreshed = false;
          scheduleRetry(true);
        }
        return;
      }
      refreshAndReconnect();
    } else if (error.message === 'unavailable') {
      // Gateway не смог проверить учётку (сбой БД, #320): повтор с экспонентой и half-open, без refresh.
      scheduleRetry(true);
    } else if (!revertedToClassicUpgrade) {
      // websocket-first в современных браузерах не фолбэчится на polling
      // (докам Socket.IO): при транспортной ошибке один раз возвращаем
      // классический порядок polling → upgrade — надёжность выше скорости.
      revertedToClassicUpgrade = true;
      client.io.opts.transports = ['polling', 'websocket'];
      wsDebugLog('revert to classic upgrade (polling → websocket)');
    }
  });

  bindSocketDataListeners(
    client,
    queryClient,
    () => invalidator,
    () => socket === client,
  );
}

export { dispatchNotification, isFirstDelivery } from './socket-dispatch-helpers.js';

export function disconnectChatSocket(): void {
  const prevSocket = socket;
  socket = null;
  socketUserId = null;
  lastHandshakeToken = null;
  isSocketRefreshing = false;
  halfOpenRefreshed = false;
  if (prevSocket === null) return;
  onlineCleanup?.();
  onlineCleanup = null;
  authTokenUnsubscribe?.();
  authTokenUnsubscribe = null;
  clearAuthRetry();
  clearReconnectSync();
  clearReauthTimer();
  hasConnectedOnce = false;
  authRetryAttempt = 0;
  presenceReporter?.dispose();
  presenceReporter = null;
  invalidator?.dispose();
  invalidator = null;
  resetConversationRooms();
  revertedToClassicUpgrade = false;
  prevSocket.removeAllListeners?.();
  prevSocket.disconnect();
  useSocketStatusStore.getState().setConnected(false);
  useTypingStore.getState().reset();
  usePresenceStore.getState().reset();
}

/** Подписка, отписка и принудительный ре-джоин комнаты беседы (членство проверяет gateway). */
export const joinConversation = (conversationId: string): void =>
  joinConversationRoom(conversationId, getChatSocket);
export const leaveConversation = (conversationId: string): void =>
  leaveConversationRoom(conversationId, getChatSocket);
export const rejoinConversation = (conversationId: string): void =>
  rejoinConversationRoom(conversationId, getChatSocket);

// Синхронный разрыв WS при любом сбросе сессии (logout, смена аккаунта, истёкший refresh, W1-01).
registerSessionReset(disconnectChatSocket);
