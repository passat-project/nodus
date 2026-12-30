import { create } from 'zustand';
import { ui, type AuthTokens, type AuthUser } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from './api-client.js';
import {
  clearSensitiveAdminCache,
  decodeAccessJwtClaims,
  handleCrossTabAdminModeTransition,
  markAdminModeTokenSynced,
  notifyAdminModeChanged,
  patchUserFromJwt,
  resetAdminModeSyncState,
  runHandleAdminModeExpired,
  switchAdminMode,
} from './auth-admin-mode.js';
import {
  broadcastAuthTabMessage,
  runWithRefreshLock,
  subscribeAuthTabSync,
} from './auth-tab-sync.js';
import { setCurrentUserId } from './lib/current-user-id.js';
import { queryClient } from './lib/query-client.js';
import { disableWebPush, unsubscribeLocalWebPush } from './lib/web-push.js';
import { resetSessionState } from './session-reset.js';
import { preloadAvatarImage } from './ui/avatar-preload.js';

type AuthStatus = 'unknown' | 'authenticated' | 'anonymous';

interface AuthState {
  status: AuthStatus;
  accessToken: string | null;
  user: AuthUser | null;
  /** Логин: токены + карточка me. */
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Принудительный локальный выход по событию сервера `auth:revoked` (без запроса к API). */
  forceLogout: () => void;
  /** Прозрачное обновление access по refresh-cookie; false — обновить не
   *  удалось (сессия мертва ИЛИ сервер недоступен — см. isSessionDead). */
  tryRefresh: (options?: {
    /** Подавить только тост «Режим администратора завершён» (кэш и WS всё равно сбрасываются, #2060). */
    suppressAdminModeToast?: boolean;
    /** Подавить локальные побочные эффекты понижения режима, когда вызывающий (`runHandleAdminModeExpired`) выполняет их сам (#2018, #2060). */
    skipAdminModeSideEffects?: boolean;
  }) => Promise<boolean>;
  /** Перечитать карточку `/auth/me` (актуальные права и модули после `auth:reauth`, #1639). */
  refreshMe: () => Promise<void>;
  /** Включает «Режим администратора» на 60 минут по текущему паролю (#2018). */
  enableAdminMode: (password: string) => Promise<void>;
  /** Немедленно выключает «Режим администратора» в текущей сессии (#2018). */
  disableAdminMode: () => Promise<void>;
  /** Мягкое singleflight-понижение прав при `401 AUTH_ADMIN_MODE_EXPIRED` или обнулении таймера (#2018). */
  handleAdminModeExpired: () => Promise<boolean>;
  /** Точечное обновление карточки вошедшего (#923): правка своего профиля
   *  меняет имя в топбаре без перезагрузки. */
  updateProfile: (patch: Partial<AuthUser>) => void;
  /** Стартовый bootstrap: есть ли живая сессия. */
  bootstrap: () => Promise<void>;
}

/**
 * Auth-состояние SPA (zustand): access-токен только в памяти (не localStorage —
 * защита от XSS-угона), refresh — httpOnly-cookie на стороне API.
 */

/** Дедупликация параллельных refresh: один in-flight запрос на всех
 * (пакет 401 после простоя, retry React Query). Серверный reuse-detection
 * иначе отозвал бы сессию при двух refresh с одной cookie. */
let refreshInFlight: Promise<boolean> | null = null;

/** Дедуп параллельных bootstrap (гарды /login и оболочки, повторный
 *  beforeLoad после invalidate): один /auth/refresh + /auth/me на всех. */
let bootstrapInFlight: Promise<void> | null = null;

/** Дедуп параллельных перечитываний `/auth/me` в рамках одного `accessToken` (#1639). */
let refreshMeInFlight: { token: string; promise: Promise<void> } | null = null;

/** Извлекает `permissions` из payload свежевыданного access-JWT (#1639). */
export function extractJwtPermissions(token: string): string[] | null {
  return decodeAccessJwtClaims(token)?.permissions ?? null;
}

/** Сессия МЕРТВА — только ответ сервера 401 (AUTH_SESSION_INVALID /
 *  UNAUTHENTICATED). Обрыв сети (ApiError status 0 / TypeError fetch), 5xx,
 *  429 — сервер недоступен, а не сессия: выкидывать на /login нельзя
 *  (живая cookie осталась, следующий запрос обновит токен сам). */
function isSessionDead(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

const ANONYMOUS = { status: 'anonymous', accessToken: null, user: null } as const;

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'unknown',
  accessToken: null,
  user: null,

  async login(email, password) {
    const prevUserId = get().user?.id ?? null;
    const tokens = await api<AuthTokens>('/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    });
    // Атомарно: токен попадает в стор ВМЕСТЕ с карточкой me — упавший /auth/me
    // не оставляет «полувход» (токен без пользователя и статуса).
    const user = await api<AuthUser>('/auth/me', { bearer: tokens.accessToken });
    if (prevUserId && prevUserId !== user.id) {
      resetSessionState(prevUserId);
    }
    preloadAvatarImage(user.avatarUrl);
    set({ status: 'authenticated', accessToken: tokens.accessToken, user });
    broadcastAuthTabMessage({
      type: 'refreshed',
      userId: user.id,
      accessToken: tokens.accessToken,
    });
  },

  updateProfile(patch) {
    if (patch.avatarUrl) preloadAvatarImage(patch.avatarUrl);
    set((state) => (state.user ? { user: { ...state.user, ...patch } } : state));
  },

  async logout() {
    // Сброс — ПОСЛЕ set(ANONYMOUS), но ключи чистим по прежнему пользователю:
    // иначе личные данные завершившейся сессии остались бы в браузере.
    const userId = get().user?.id ?? null;
    try {
      // Сначала снимаем Web Push подписку устройства, пока access-токен ещё валиден (#1283).
      await disableWebPush().catch(() => undefined);
      await api('/auth/logout', { method: 'POST', auth: false });
    } finally {
      resetAdminModeSyncState();
      set(ANONYMOUS);
      resetSessionState(userId);
      broadcastAuthTabMessage({ type: 'logout', userId });
    }
  },

  forceLogout() {
    const userId = get().user?.id ?? null;
    if (get().status === 'anonymous' && get().accessToken === null) return;
    resetAdminModeSyncState();
    set(ANONYMOUS);
    resetSessionState(userId);
    void unsubscribeLocalWebPush();
    broadcastAuthTabMessage({ type: 'logout', userId });
  },

  async tryRefresh(options?: {
    suppressAdminModeToast?: boolean;
    skipAdminModeSideEffects?: boolean;
  }) {
    refreshInFlight ??= (async () => {
      const actorId = get().user?.id ?? null;
      const tokenBeforeLock = get().accessToken;
      try {
        return await runWithRefreshLock(async () => {
          // Если пока мы ждали кросс-вкладочную блокировку, соседняя вкладка уже прислала
          // свежий токен для того же аккаунта — лишний POST /auth/refresh не нужен (W1-06).
          const beforeCall = get();
          if (
            beforeCall.status === 'authenticated' &&
            actorId !== null &&
            beforeCall.user?.id === actorId &&
            beforeCall.accessToken !== null &&
            beforeCall.accessToken !== tokenBeforeLock
          ) {
            return true;
          }
          if (beforeCall.status === 'anonymous') return false;
          if (
            actorId !== null &&
            beforeCall.status === 'authenticated' &&
            beforeCall.user?.id !== actorId
          ) {
            return false;
          }

          const tokens = await api<AuthTokens>('/auth/refresh', { method: 'POST', auth: false });
          const current = get();
          if (current.status === 'anonymous') return false;
          if (current.status === 'authenticated') {
            if (!actorId || current.user?.id !== actorId) return false;
            if (tokens.userId !== actorId) {
              set(ANONYMOUS);
              resetSessionState(actorId);
              void unsubscribeLocalWebPush();
              return false;
            }
          }
          const nextUser =
            current.status === 'authenticated' && current.user
              ? patchUserFromJwt(current.user, tokens.accessToken)
              : null;
          const wasAdmin = Boolean(current.user?.adminModeUntil);
          const isNowAdmin = Boolean(nextUser?.adminModeUntil);
          const supervisionChanged =
            Boolean(current.user?.adminSupervision) !== Boolean(nextUser?.adminSupervision);
          const adminModeChanged =
            current.status === 'authenticated' &&
            Boolean(nextUser) &&
            (wasAdmin !== isNowAdmin || supervisionChanged);
          set({
            accessToken: tokens.accessToken,
            ...(nextUser ? { user: nextUser } : {}),
          });
          // Отправляем broadcast ВНУТРИ Web Lock до его освобождения (даже при skipAdminModeSideEffects),
          // чтобы остальные вкладки мгновенно получили свежий токен без N лишних POST /auth/refresh (#2018).
          if (adminModeChanged) {
            broadcastAuthTabMessage({
              type: 'admin-mode-changed',
              userId: tokens.userId,
              accessToken: tokens.accessToken,
            });
            if (!options?.skipAdminModeSideEffects) {
              markAdminModeTokenSynced(tokens.accessToken);
              notifyAdminModeChanged();
              const lostSupervision =
                Boolean(current.user?.adminSupervision) && !nextUser?.adminSupervision;
              if ((wasAdmin && !isNowAdmin) || lostSupervision) {
                clearSensitiveAdminCache();
                if (wasAdmin && !isNowAdmin && !options?.suppressAdminModeToast) {
                  toast.info(ui.auth.adminModeExpiredToast);
                }
              } else {
                void queryClient.invalidateQueries();
              }
              void get().refreshMe();
            }
          } else if (!options?.skipAdminModeSideEffects) {
            broadcastAuthTabMessage({
              type: 'refreshed',
              userId: tokens.userId,
              accessToken: tokens.accessToken,
            });
          }
          return true;
        });
      } catch (error) {
        if (isSessionDead(error) && (get().user?.id ?? null) === actorId) {
          set(ANONYMOUS);
          void unsubscribeLocalWebPush();
          // Сбрасываем кэш только у реально вошедшей вкладки: анонимный bootstrap
          // (`/login`, `/reset`, `/invite`) не должен трогать активные запросы
          // публичной страницы (W9-16, #1789).
          if (actorId !== null) {
            resetSessionState(actorId);
            broadcastAuthTabMessage({ type: 'logout', userId: actorId });
          }
        }
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  },

  async refreshMe() {
    const { status, accessToken, user } = get();
    if (status !== 'authenticated' || !accessToken || !user) return;
    if (refreshMeInFlight?.token === accessToken) return refreshMeInFlight.promise;
    const actorId = user.id;
    let entry: { token: string; promise: Promise<void> } | null = null;
    const promise = (async () => {
      try {
        const fresh = await api<AuthUser>('/auth/me', { bearer: accessToken });
        // Применяем, только если не сменились ни аккаунт, ни access-токен во вкладке
        // (иначе медленный ответ от старого токена перезаписал бы более свежие права).
        if (
          get().status === 'authenticated' &&
          get().user?.id === actorId &&
          get().accessToken === accessToken
        ) {
          preloadAvatarImage(fresh.avatarUrl);
          set({ user: fresh });
        }
      } catch {
        // Ошибка фонового добора `/auth/me` не должна ломать активную сессию:
        // актуальные `permissions` уже подхвачены из свежего access-JWT.
      } finally {
        if (entry && refreshMeInFlight === entry) refreshMeInFlight = null;
      }
    })();
    entry = { token: accessToken, promise };
    refreshMeInFlight = entry;
    return promise;
  },

  enableAdminMode(password) {
    return switchAdminMode({ getState: get, setState: set }, 'enable', password);
  },

  disableAdminMode() {
    return switchAdminMode({ getState: get, setState: set }, 'disable');
  },

  handleAdminModeExpired() {
    return runHandleAdminModeExpired({ getState: get, setState: set });
  },

  async bootstrap() {
    if (get().status !== 'unknown') return;
    bootstrapInFlight ??= (async () => {
      try {
        const alive = await get().tryRefresh();
        // Не обновили: мёртвая сессия → tryRefresh уже поставил anonymous;
        // сервер недоступен → статус остаётся 'unknown' (гард оболочки
        // показывает экран ошибки, следующий заход повторит bootstrap).
        if (!alive) return;
        try {
          const user = await api<AuthUser>('/auth/me');
          // Если пока шёл /auth/me, соседняя вкладка прислала logout — не завершаем вход.
          if (get().status !== 'unknown') return;
          preloadAvatarImage(user.avatarUrl);
          set({ status: 'authenticated', user });
        } catch (error) {
          if (isSessionDead(error)) {
            set(ANONYMOUS);
            // Bootstrap идёт из `unknown` — вошедшей сессии в вкладке не было,
            // сбрасывать нечего и активные запросы страницы трогать нельзя (#1789).
            void unsubscribeLocalWebPush();
          } else {
            set({ status: 'unknown', accessToken: null, user: null });
          }
        }
      } finally {
        bootstrapInFlight = null;
      }
    })();
    return bootstrapInFlight;
  },
}));

// Потребители вне auth-store (persist-хранилища, хуки) читают «кто сейчас
// вошёл» через мост, не импортируя этот стор (AUD-005).
setCurrentUserId(useAuthStore.getState().user?.id ?? null);
useAuthStore.subscribe((state) => setCurrentUserId(state.user?.id ?? null));

// Синхронизация свежего токена и выхода между вкладками одного браузера (W1-06).
subscribeAuthTabSync((message) => {
  const current = useAuthStore.getState();
  if (message.type === 'logout') {
    if (
      message.userId !== null &&
      current.user?.id !== undefined &&
      current.user.id !== message.userId
    ) {
      // Запоздалый logout прежнего аккаунта не должен разлогинивать уже вошедшего другого пользователя.
      return;
    }
    if (
      current.status === 'authenticated' ||
      (current.status === 'unknown' && current.accessToken !== null)
    ) {
      const actorId = current.user?.id ?? message.userId;
      useAuthStore.setState(ANONYMOUS);
      resetSessionState(actorId);
    }
    return;
  }
  if (current.status !== 'authenticated' || !current.user) return;
  if (current.user.id !== message.userId) {
    // В другой вкладке вошли под другим аккаунтом — гасим текущую вкладку (#747).
    const actorId = current.user.id;
    useAuthStore.setState(ANONYMOUS);
    resetSessionState(actorId);
    void unsubscribeLocalWebPush();
    return;
  }
  const nextUser = patchUserFromJwt(current.user, message.accessToken);
  useAuthStore.setState({ accessToken: message.accessToken, user: nextUser });
  handleCrossTabAdminModeTransition(current.user, nextUser, message.accessToken, message.type, () =>
    useAuthStore.getState().refreshMe(),
  );
});
