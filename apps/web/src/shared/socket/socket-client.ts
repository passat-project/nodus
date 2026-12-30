import type { QueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';

import { isDomainMocked } from '../api/api-mock-config.js';
import { isPresenceActive } from '../attention/attention-store.js';
import { useAuthStore } from '../auth-store.js';
import { registerAdminModeChangeHandler } from '../auth-admin-mode.js';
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
import {
  bindWindowOnlineReconnect,
  computeWsRetryDelay,
  createTimerSlot,
} from './socket-reconnect.js';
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
/** Пропустить дублирующий `invalidateAfterReconnect` после явного переподключения режима админа (#2018). */
let skipNextReconnectSync = false;
const reconnectSync = createTimerSlot();
const reauthSlot = createTimerSlot();
const authRetrySlot = createTimerSlot();
const RECONNECT_JITTER_MAX_MS = 6_000;
const REAUTH_JITTER_MIN_MS = 1_000;
const REAUTH_JITTER_MAX_MS = 3_000;
let onlineCleanup: (() => void) | null = null;
let authTokenUnsubscribe: (() => void) | null = null;
let lastHandshakeToken: string | null = null;
let isSocketRefreshing = false;
let halfOpenRefreshed = false;
let authRetryAttempt = 0;
const AUTH_RETRY_BASE_MS = 1_000;
const AUTH_RETRY_MAX_MS = 30_000;
const AUTH_RETRY_MAX_ATTEMPTS = 8;
const AUTH_RETRY_COOLDOWN_MS = 90_000;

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

  const scheduleReconnectSync = (sync: () => void) => {
    const delay = Math.floor(Math.random() * RECONNECT_JITTER_MAX_MS);
    reconnectSync.set(() => {
      if (socket === client) sync();
    }, delay);
  };

  onlineCleanup = bindWindowOnlineReconnect(
    client,
    () => socket === client,
    () => {
      authRetryAttempt = 0;
      authRetrySlot.clear();
      scheduleReconnectSync(() => invalidateAfterOnline(queryClient));
    },
  );
  authTokenUnsubscribe =
    useAuthStore.subscribe?.((state, prev) => {
      if (
        socket === client &&
        authRetryAttempt >= AUTH_RETRY_MAX_ATTEMPTS &&
        !reauthSlot.active &&
        !isSocketRefreshing &&
        state.status === 'authenticated' &&
        state.user?.id === socketUserId &&
        state.accessToken !== null &&
        state.accessToken !== prev.accessToken &&
        state.accessToken !== lastHandshakeToken &&
        !client.connected
      ) {
        halfOpenRefreshed = false;
        authRetrySlot.clear();
        client.connect();
      }
    }) ?? null;

  let pendingReauthReason: string | null = null;

  client.on('connect', () => {
    if (socket !== client) return;
    pendingReauthReason = null;
    halfOpenRefreshed = false;
    status.setConnected(true);
    authRetrySlot.clear();
    authRetryAttempt = 0;
    presenceReporter?.onConnect();
    wsDebugLog('connect', 'transport:', client.io.engine.transport.name);
    client.io.engine.once('upgrade', () => {
      wsDebugLog('upgrade →', client.io.engine.transport.name);
    });
    // Reconnect (PERF-14): при первом старте SPA кэш и так грузится сам —
    // делаем только join бесед; при реальном переподключении после обрыва
    // сглаживаем рефечи случайным джиттером (0–1.5 с) и точечным списком бесед.
    // При штатном переподключении после смены режима админа кэш уже сброшен/инвалидирован —
    // пропускаем дублирующий `invalidateAfterReconnect` (#2018).
    const isReconnect = hasConnectedOnce;
    const shouldSync = isReconnect && !skipNextReconnectSync;
    skipNextReconnectSync = false;
    hasConnectedOnce = true;
    invalidator?.flush();
    rejoinAllConversations(getChatSocket);
    if (shouldSync) {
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
    reauthSlot.clear();
    if (socket !== client) return;
    useAuthStore.getState().forceLogout();
  });
  const scheduleRetry = (allowHalfOpen = true) => {
    if (authRetrySlot.active) return;
    const isCooldown = authRetryAttempt >= AUTH_RETRY_MAX_ATTEMPTS;
    if (isCooldown && !allowHalfOpen) return;
    const delay = computeWsRetryDelay(
      authRetryAttempt,
      AUTH_RETRY_MAX_ATTEMPTS,
      AUTH_RETRY_BASE_MS,
      AUTH_RETRY_MAX_MS,
      AUTH_RETRY_COOLDOWN_MS,
    );
    if (!isCooldown) authRetryAttempt += 1;
    authRetrySlot.set(() => {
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
    reconnectSync.clear();
    status.setConnected(false);
    presenceReporter?.onDisconnect();
    wsDebugLog('disconnect:', reason);
    if (reason === 'io server disconnect' && pendingReauthReason !== null) {
      const reauthReason = pendingReauthReason;
      pendingReauthReason = null;
      reauthSlot.clear();
      const minDelay =
        reauthReason === 'role_access_changed' ||
        reauthReason === 'password_changed' ||
        reauthReason === 'email_changed'
          ? REAUTH_JITTER_MIN_MS
          : 0;
      const reauthDelay = minDelay + Math.floor(Math.random() * REAUTH_JITTER_MAX_MS);
      reauthSlot.set(() => {
        if (socket !== client) return;
        refreshAndReconnect(() => {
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
  socket = socketUserId = lastHandshakeToken = null;
  isSocketRefreshing = halfOpenRefreshed = false;
  if (prevSocket === null) return;
  onlineCleanup?.();
  authTokenUnsubscribe?.();
  onlineCleanup = authTokenUnsubscribe = null;
  authRetrySlot.clear();
  reconnectSync.clear();
  reauthSlot.clear();
  hasConnectedOnce = revertedToClassicUpgrade = skipNextReconnectSync = false;
  authRetryAttempt = 0;
  presenceReporter?.dispose();
  invalidator?.dispose();
  presenceReporter = invalidator = null;
  resetConversationRooms();
  prevSocket.removeAllListeners?.();
  prevSocket.disconnect();
  useSocketStatusStore.getState().setConnected(false);
  useTypingStore.getState().reset();
  usePresenceStore.getState().reset();
}

export const joinConversation = (id: string): void => joinConversationRoom(id, getChatSocket);
export const leaveConversation = (id: string): void => leaveConversationRoom(id, getChatSocket);
export const rejoinConversation = (id: string): void => rejoinConversationRoom(id, getChatSocket);

/** Переподключает живой WS с новым `accessToken` при смене режима администратора (#2018). */
export function reconnectChatSocketWithFreshToken(): void {
  if (!socket || useAuthStore.getState().status !== 'authenticated') return;
  authRetrySlot.clear();
  reauthSlot.clear();
  authRetryAttempt = 0;
  halfOpenRefreshed = false;
  skipNextReconnectSync = true;
  if (socket.connected || socket.active) socket.disconnect();
  socket.connect();
}

registerSessionReset(disconnectChatSocket);
registerAdminModeChangeHandler(reconnectChatSocketWithFreshToken);
