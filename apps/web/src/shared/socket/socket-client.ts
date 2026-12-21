import type { QueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';

import { isDomainMocked } from '../api/api-mock-config.js';
import { rolesKeys } from '../api/roles.js';
import { absencesKeys } from '../absences/absences-keys.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { useAuthStore } from '../auth-store.js';
import { registerSessionReset } from '../session-reset.js';
import { chatKeys } from '../chat/chat-keys.js';
import { invalidateConversationLists } from '../chat/conversation-list-invalidation.js';
import { createPresenceReporter, type PresenceReporter } from './presence-reporter.js';
import { usePresenceStore } from './presence-store.js';
import { bindSocketDataListeners } from './socket-data-listeners.js';
import { createRealtimeInvalidator, type RealtimeInvalidator } from './socket-invalidation.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';
import { bindWindowOnlineReconnect, notifySocketReconnect } from './socket-reconnect.js';
import {
  getJoinedConversations,
  joinConversationRoom,
  leaveConversationRoom,
  rejoinAllConversations,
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

export function getChatSocket(): Socket | null {
  return socket;
}

export function connectChatSocket(queryClient: QueryClient): void {
  if (isDomainMocked('chat')) {
    return;
  }
  const currentUserId = useAuthStore.getState().user?.id ?? null;
  if (socket !== null) {
    // Сменился аккаунт — принудительно закрываем сокет прежнего пользователя (W1-01).
    if (socketUserId === currentUserId) {
      return;
    }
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
      cb({ token });
    },
  });
  socket = client;
  socketUserId = currentUserId;
  invalidator = createRealtimeInvalidator(queryClient);
  presenceReporter = createPresenceReporter(client);
  const status = useSocketStatusStore.getState();

  // Выход из кратковременного офлайна (`window` `'offline'` → `'online'`, #1622):
  // сбрасываем backoff, перезапускаем half-open WS и перечитываем открытые беседы.
  onlineCleanup = bindWindowOnlineReconnect(
    client,
    () => socket === client,
    () => {
      authRetryAttempt = 0;
      clearAuthRetry();
      for (const conversationId of getJoinedConversations()) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
        void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
      }
    },
  );
  // Приход свежего `accessToken` в стор (от HTTP-клиента или другой вкладки) выводит WS из cooldown.
  authTokenUnsubscribe =
    useAuthStore.subscribe?.((state, prev) => {
      if (
        socket === client &&
        state.status === 'authenticated' &&
        state.user?.id === socketUserId &&
        state.accessToken !== null &&
        state.accessToken !== prev.accessToken &&
        state.accessToken !== lastHandshakeToken &&
        !client.connected
      ) {
        authRetryAttempt = 0;
        clearAuthRetry();
        client.connect();
      }
    }) ?? null;

  let pendingReauthReason: string | null = null;

  client.on('connect', () => {
    if (socket !== client) return;
    pendingReauthReason = null;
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
      clearReconnectSync();
      const delay = Math.floor(Math.random() * RECONNECT_JITTER_MAX_MS);
      reconnectSyncTimer = setTimeout(() => {
        reconnectSyncTimer = null;
        if (socket !== client) return;
        invalidateConversationLists(queryClient);
        for (const conversationId of getJoinedConversations()) {
          void queryClient.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
          void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
        }
        void queryClient.invalidateQueries({ queryKey: ['notifications'] });
        void queryClient.invalidateQueries({ queryKey: tasksKeys.timer() });
        void queryClient.invalidateQueries({ queryKey: absencesKeys.current() });
        void queryClient.invalidateQueries({ queryKey: absencesKeys.windows() });
        notifySocketReconnect();
      }, delay);
    }
  });
  // SEC-06 / SEC-18: сервер уведомил о смене прав или ротации пароля перед разрывом —
  // пробуем прозрачный refresh и переподключение (отозванные сессии уйдут на экран входа).
  client.on('auth:reauth', (payload?: { reason?: unknown }) => {
    pendingReauthReason = typeof payload?.reason === 'string' ? payload.reason : 'unknown';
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
  const refreshAndReconnect = (onSuccess?: () => void) => {
    const currentToken = useAuthStore.getState().accessToken;
    if (currentToken !== null && currentToken !== lastHandshakeToken) {
      if (authRetryAttempt === 0) {
        authRetryAttempt = 1;
        client.connect();
      } else {
        scheduleRetry();
      }
      onSuccess?.();
      return;
    }
    void useAuthStore
      .getState()
      .tryRefresh()
      .then((refreshed) => {
        if (socket !== client) return;
        if (refreshed) {
          if (authRetryAttempt === 0) {
            authRetryAttempt = 1;
            client.connect();
          } else {
            scheduleRetry();
          }
          onSuccess?.();
        } else if (useAuthStore.getState().status === 'authenticated') {
          scheduleRetry();
        }
      })
      .catch(() => undefined);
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
          // После смены прав роли перечитываем `/auth/me` и точечно инвалидируем роли и карточки (#1639).
          if (reauthReason === 'role_access_changed') {
            const refreshMe = useAuthStore.getState().refreshMe;
            void (refreshMe ? refreshMe() : Promise.resolve()).then(() => {
              if (socket !== client) return;
              void queryClient.invalidateQueries({ queryKey: rolesKeys.all });
              void queryClient.invalidateQueries({ queryKey: ['directory', 'user'] });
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
        scheduleRetry(true);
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
  if (prevSocket === null) {
    return;
  }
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

/** Подписка на комнату беседы (членство проверяет gateway). */
export function joinConversation(conversationId: string): void {
  joinConversationRoom(conversationId, getChatSocket);
}

/** Отписка от комнаты беседы при закрытии последнего хоста. */
export function leaveConversation(conversationId: string): void {
  leaveConversationRoom(conversationId, getChatSocket);
}

// Синхронный разрыв WS при любом сбросе сессии (logout, смена аккаунта, истёкший refresh, W1-01).
registerSessionReset(() => {
  disconnectChatSocket();
});
