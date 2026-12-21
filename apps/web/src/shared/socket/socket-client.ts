import type { QueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import {
  CHAT_EVENTS,
  REALTIME_EVENTS,
  presenceStatusSchema,
  realtimeEnvelopeSchema,
  type PresenceStatus,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { isDomainMocked } from '../api/api-mock-config.js';
import { rolesKeys } from '../api/roles.js';
import { absencesKeys } from '../absences/absences-keys.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { useAuthStore } from '../auth-store.js';
import { registerSessionReset } from '../session-reset.js';
import { chatKeys } from '../chat/chat-keys.js';
import { invalidateConversationLists } from '../chat/conversation-list-invalidation.js';
import { createPresenceReporter, type PresenceReporter } from './presence-reporter.js';
import { usePresenceStore, type PresenceSnapshotItem } from './presence-store.js';
import { notifyDesktopMessage } from '../desktop/desktop-notify.js';
import { dispatchNotification, isFirstDelivery } from './socket-dispatch-helpers.js';
import { createRealtimeInvalidator, type RealtimeInvalidator } from './socket-invalidation.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';
import { bindWindowOnlineReconnect, notifySocketReconnect } from './socket-reconnect.js';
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

/** Беседы, подписанные этим клиентом (пере-join после reconnect). */
const joinedConversations = new Set<string>();
/** Счётчик хостов одной беседы (#351): беседа может быть открыта сразу в
 *  мессенджере и в карточке задачи — закрытие одного хоста не выводит
 *  другой из комнаты. */
const conversationRoomRefs = new Map<string, number>();

/** Транспортный фолбэк уже включался (revert делаем один раз за сессию). */
let revertedToClassicUpgrade = false;
/** Был ли хотя бы один успешный `connect` в текущей сессии (PERF-14). */
let hasConnectedOnce = false;
/** Таймер случайного джиттера реконнект-инвалидаций (против шторма 170 клиентов, #1431). */
let reconnectSyncTimer: ReturnType<typeof setTimeout> | null = null;
const RECONNECT_JITTER_MAX_MS = 6_000;
/** Таймер случайного джиттера при auth:reauth (смена прав роли у отдела, #1431). */
let reauthTimer: ReturnType<typeof setTimeout> | null = null;
const REAUTH_JITTER_MAX_MS = 3_000;
/** Снятие слушателей `window` `'offline'`/`'online'` (перезапуск half-open WS и догон, #1622). */
let onlineCleanup: (() => void) | null = null;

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
/** Circuit breaker: потолок подряд неудачных auth-попыток до сброса (защита офисного NAT, W1-03). */
const AUTH_RETRY_MAX_ATTEMPTS = 8;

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
      cb({ token: useAuthStore.getState().accessToken });
    },
  });
  socket = client;
  socketUserId = currentUserId;
  invalidator = createRealtimeInvalidator(queryClient);
  presenceReporter = createPresenceReporter(client);
  const status = useSocketStatusStore.getState();
  const typing = useTypingStore.getState();
  const presence = usePresenceStore.getState();

  // Выход из кратковременного офлайна (`window` `'offline'` → `'online'`, #1622):
  // перезапускаем half-open WS и сразу перечитываем открытые беседы без шторма у остальных.
  onlineCleanup = bindWindowOnlineReconnect(
    client,
    () => socket === client,
    () => {
      for (const conversationId of joinedConversations) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
        void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
      }
    },
  );

  client.on('connect', () => {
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
    for (const conversationId of joinedConversations) {
      emitJoin(conversationId);
    }
    if (isReconnect) {
      clearReconnectSync();
      const delay = Math.floor(Math.random() * RECONNECT_JITTER_MAX_MS);
      reconnectSyncTimer = setTimeout(() => {
        reconnectSyncTimer = null;
        if (socket !== client) return;
        invalidateConversationLists(queryClient);
        for (const conversationId of joinedConversations) {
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
  let pendingReauthReason: string | null = null;
  // SEC-06 / SEC-18: сервер уведомил о смене прав или ротации пароля перед разрывом —
  // пробуем прозрачный refresh и переподключение (отозванные сессии уйдут на экран входа).
  client.on('auth:reauth', (payload?: { reason?: unknown }) => {
    pendingReauthReason = typeof payload?.reason === 'string' ? payload.reason : 'unknown';
  });
  client.on('disconnect', (reason) => {
    clearReconnectSync();
    status.setConnected(false);
    presenceReporter?.onDisconnect();
    wsDebugLog('disconnect:', reason);
    if (reason === 'io server disconnect' && pendingReauthReason !== null) {
      const reauthReason = pendingReauthReason;
      pendingReauthReason = null;
      clearReauthTimer();
      // Джиттер при массовом auth:reauth (#1431): смена прав роли не бьёт залпом в /auth/refresh.
      const reauthDelay = Math.floor(Math.random() * REAUTH_JITTER_MAX_MS);
      reauthTimer = setTimeout(() => {
        reauthTimer = null;
        if (socket !== client) return;
        void useAuthStore
          .getState()
          .tryRefresh()
          .then((refreshed) => {
            if (socket !== client) return;
            if (refreshed) {
              // Не сбрасываем authRetryAttempt до успешного connect (W1-03):
              // 1-й повтор мгновенный, повторные подряд уходят в экспоненту.
              if (authRetryAttempt === 0) {
                authRetryAttempt = 1;
                client.connect();
              } else {
                scheduleRetry();
              }
              // После смены прав роли перечитываем `/auth/me` и точечно инвалидируем
              // роли и карточки профилей (`['directory', 'user']`), без шторма общего справочника (#1639).
              if (reauthReason === 'role_access_changed') {
                const refreshMe = useAuthStore.getState().refreshMe;
                void (refreshMe ? refreshMe() : Promise.resolve()).then(() => {
                  if (socket !== client) return;
                  void queryClient.invalidateQueries({ queryKey: rolesKeys.all });
                  void queryClient.invalidateQueries({ queryKey: ['directory', 'user'] });
                });
              }
            } else if (useAuthStore.getState().status === 'authenticated') {
              scheduleRetry();
            }
          })
          .catch(() => undefined);
      }, reauthDelay);
    }
  });
  /** Повтор хендшейка с экспонентой, джиттером ±25% и circuit breaker (W1-03, #1431). */
  const scheduleRetry = () => {
    if (authRetryTimer !== null || authRetryAttempt >= AUTH_RETRY_MAX_ATTEMPTS) return;
    const base = Math.min(AUTH_RETRY_BASE_MS * 2 ** authRetryAttempt, AUTH_RETRY_MAX_MS);
    const delay = Math.round(base * (0.75 + Math.random() * 0.5));
    authRetryAttempt += 1;
    authRetryTimer = setTimeout(() => {
      authRetryTimer = null;
      if (socket === client) client.connect();
    }, delay);
  };

  client.on('connect_error', (error: Error) => {
    status.setConnected(false);
    wsDebugLog('connect_error:', error.message, (error as { description?: unknown }).description);
    if (error.message === 'unauthorized') {
      if (authRetryAttempt >= AUTH_RETRY_MAX_ATTEMPTS) return;
      void useAuthStore
        .getState()
        .tryRefresh()
        .then((refreshed) => {
          if (socket !== client) return;
          if (refreshed) {
            // 1-й unauthorized (обычное истечение JWT) → немедленный connect;
            // повторный подряд (свежий JWT снова отвергнут) → экспоненциальный backoff (W1-03).
            if (authRetryAttempt === 0) {
              authRetryAttempt = 1;
              client.connect();
            } else {
              scheduleRetry();
            }
          } else if (useAuthStore.getState().status === 'authenticated') {
            scheduleRetry();
          }
        })
        .catch(() => undefined);
    } else if (error.message === 'unavailable') {
      // Gateway не смог проверить учётку (сбой БД, #320): отказ middleware —
      // Socket.IO сам НЕ переподключается; повтор с экспонентой, без refresh.
      scheduleRetry();
    } else if (!revertedToClassicUpgrade) {
      // websocket-first в современных браузерах не фолбэчится на polling
      // (докам Socket.IO): при транспортной ошибке один раз возвращаем
      // классический порядок polling → upgrade — надёжность выше скорости.
      revertedToClassicUpgrade = true;
      client.io.opts.transports = ['polling', 'websocket'];
      wsDebugLog('revert to classic upgrade (polling → websocket)');
    }
  });

  for (const event of DOMAIN_EVENTS) {
    client.on(event, (raw: unknown) => {
      const parsed = realtimeEnvelopeSchema.safeParse(raw);
      if (parsed.success) {
        invalidator?.handle(parsed.data satisfies RealtimeEnvelope);
        // Уведомления — только попапы десктоп-оболочки (#650, #254): гейты
        // (не своё, беседа не открыта, трэд) внутри.
        if (parsed.data.type === CHAT_EVENTS.MESSAGE_SENT && isFirstDelivery(parsed.data.payload)) {
          notifyDesktopMessage(parsed.data.payload, queryClient);
        }
        wsDebugLog('domain event:', parsed.data.type);
        dispatchNotification(parsed.data);
      }
    });
  }
  client.on(REALTIME_EVENTS.TYPING, (raw: unknown) => {
    const payload = raw as {
      conversationId?: unknown;
      userId?: unknown;
      threadRootId?: unknown;
    };
    if (typeof payload.conversationId === 'string' && typeof payload.userId === 'string') {
      typing.touch(
        payload.conversationId,
        payload.userId,
        typeof payload.threadRootId === 'string' ? payload.threadRootId : null,
      );
    }
  });
  client.on(REALTIME_EVENTS.PRESENCE_SNAPSHOT, (raw: unknown) => {
    const payload = raw as { entries?: unknown };
    if (!Array.isArray(payload.entries)) return;
    const entries: PresenceSnapshotItem[] = [];
    for (const item of payload.entries) {
      const rec = item as { user?: { id?: unknown }; status?: unknown };
      const parsedStatus = presenceStatusSchema.safeParse(rec.status);
      if (typeof rec.user?.id === 'string' && parsedStatus.success) {
        entries.push({ user: { id: rec.user.id }, status: parsedStatus.data });
      }
    }
    presence.applySnapshot(entries);
  });
  client.on(REALTIME_EVENTS.PRESENCE_UPDATED, (raw: unknown) => {
    const payload = raw as { user?: { id?: unknown }; status?: unknown };
    const parsedStatus = presenceStatusSchema.safeParse(payload.status);
    if (typeof payload.user?.id === 'string' && parsedStatus.success) {
      presence.setStatus(payload.user.id, parsedStatus.data satisfies PresenceStatus);
    }
  });
}

export { dispatchNotification, isFirstDelivery } from './socket-dispatch-helpers.js';

export function disconnectChatSocket(): void {
  if (socket === null) {
    socketUserId = null;
    return;
  }
  socket.disconnect();
  socket = null;
  socketUserId = null;
  onlineCleanup?.();
  onlineCleanup = null;
  clearAuthRetry();
  clearReconnectSync();
  clearReauthTimer();
  hasConnectedOnce = false;
  authRetryAttempt = 0;
  presenceReporter?.dispose();
  presenceReporter = null;
  invalidator?.dispose();
  invalidator = null;
  joinedConversations.clear();
  conversationRoomRefs.clear();
  revertedToClassicUpgrade = false;
  useSocketStatusStore.getState().setConnected(false);
  useTypingStore.getState().reset();
  usePresenceStore.getState().reset();
}

/** Подписка на комнату беседы (членство проверяет gateway). */
export function joinConversation(conversationId: string): void {
  conversationRoomRefs.set(conversationId, (conversationRoomRefs.get(conversationId) ?? 0) + 1);
  if (joinedConversations.has(conversationId)) {
    return;
  }
  joinedConversations.add(conversationId);
  emitJoin(conversationId);
}

export function leaveConversation(conversationId: string): void {
  const refs = (conversationRoomRefs.get(conversationId) ?? 1) - 1;
  if (refs > 0) {
    conversationRoomRefs.set(conversationId, refs);
    return;
  }
  conversationRoomRefs.delete(conversationId);
  joinedConversations.delete(conversationId);
  socket?.emit('conv:leave', { conversationId });
}

function emitJoin(conversationId: string): void {
  socket?.emit('conv:join', { conversationId }, (ack: { ok?: boolean; error?: string } | null) => {
    // При временной недоступности шлюза/БД или rate_limited оставляем беседу в
    // наборе переподписки, чтобы после восстановления связи join повторился (OPS-06, W1-12).
    if (!ack?.ok && ack?.error !== 'unavailable' && ack?.error !== 'rate_limited') {
      // Постоянный отказ (не член / лимит) — не держим в карте пере-join.
      joinedConversations.delete(conversationId);
    }
  });
}

// Синхронный разрыв WS при любом сбросе сессии (logout, смена аккаунта, истёкший refresh, W1-01).
registerSessionReset(() => {
  disconnectChatSocket();
});
