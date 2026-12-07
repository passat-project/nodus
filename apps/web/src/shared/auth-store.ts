import { create } from 'zustand';
import type { AuthTokens, AuthUser } from '@nodus/contracts';

import { api, ApiError } from './api-client.js';
import { setCurrentUserId } from './lib/current-user-id.js';
import { disableWebPush, unsubscribeLocalWebPush } from './lib/web-push.js';
import { resetSessionState } from './session-reset.js';
import { preloadAvatarImage, resetPreloadedAvatars } from './ui/avatar-preload.js';

type AuthStatus = 'unknown' | 'authenticated' | 'anonymous';

interface AuthState {
  status: AuthStatus;
  accessToken: string | null;
  user: AuthUser | null;
  /** Логин: токены + карточка me. */
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Прозрачное обновление access по refresh-cookie; false — обновить не
   *  удалось (сессия мертва ИЛИ сервер недоступен — см. isSessionDead). */
  tryRefresh: () => Promise<boolean>;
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
    const tokens = await api<AuthTokens>('/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    });
    // Атомарно: токен попадает в стор ВМЕСТЕ с карточкой me — упавший /auth/me
    // не оставляет «полувход» (токен без пользователя и статуса).
    const user = await api<AuthUser>('/auth/me', { bearer: tokens.accessToken });
    preloadAvatarImage(user.avatarUrl);
    set({ status: 'authenticated', accessToken: tokens.accessToken, user });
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
      set(ANONYMOUS);
      resetPreloadedAvatars();
      resetSessionState(userId);
    }
  },

  async tryRefresh() {
    refreshInFlight ??= (async () => {
      const actorId = get().user?.id ?? null;
      try {
        const tokens = await api<AuthTokens>('/auth/refresh', { method: 'POST', auth: false });
        const current = get();
        // Анонимную вкладку refresh не воскрешает: сессия погашена явно
        // (logout или несовпадение аккаунта ниже).
        if (current.status === 'anonymous') return false;
        if (current.status === 'authenticated') {
          // Пока шёл refresh, сессию сменили в этой вкладке — чужой ответ не
          // применяем: вход/выход уже поставил актуальное состояние.
          if (!actorId || current.user?.id !== actorId) return false;
          // Refresh-cookie общая на браузер: в другой вкладке могли выйти из A
          // и войти в B — сервер вернёт токен B. Токен чужого аккаунта не
          // применяем, сессию этой вкладки считаем мёртвой (#747).
          if (tokens.userId !== actorId) {
            set(ANONYMOUS);
            resetSessionState(actorId);
            return false;
          }
        }
        // 'unknown' — bootstrap: cookie определяет сессию, актёра подтвердит /auth/me.
        set({ accessToken: tokens.accessToken });
        return true;
      } catch (error) {
        // Анонимом делает только мёртвая сессия; при недоступном сервере
        // статус не трогаем (обрыв сети не выкидывает на /login). Поздний
        // 401 прежней сессии не должен гасить уже новую (#747).
        if (isSessionDead(error) && (get().user?.id ?? null) === actorId) {
          set(ANONYMOUS);
          resetSessionState(actorId);
          void unsubscribeLocalWebPush();
        }
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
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
          preloadAvatarImage(user.avatarUrl);
          set({ status: 'authenticated', user });
        } catch (error) {
          if (isSessionDead(error)) {
            set(ANONYMOUS);
            resetSessionState(null);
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
