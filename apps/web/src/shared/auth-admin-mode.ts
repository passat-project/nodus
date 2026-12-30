import { ErrorCode, ui, type AdminModeStatus, type AuthUser } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError, api } from './api-client.js';
import { broadcastAuthTabMessage } from './auth-tab-sync.js';
import { queryClient } from './lib/query-client.js';
import { preloadAvatarImage } from './ui/avatar-preload.js';

/**
 * Вспомогательные примитивы и действия клиентского «Режима администратора» (#2018):
 * - мост уведомления `socket-client` о смене режима (без циклического импорта с `auth-store`);
 * - безопасное декодирование claim-ов access-JWT (`permissions`, `adm`, `admExp`, `admSup`);
 * - очистка конфиденциального кэша TanStack Query при понижении прав (`removeQueries` + `resetQueries`);
 * - дедупликация межвкладочных переходов и singleflight `expired` с защитой от clock skew.
 */

type AdminModeChangeHandler = () => void;

const changeHandlers = new Set<AdminModeChangeHandler>();
let adminModeExpiredInFlight: Promise<boolean> | null = null;
let lastAdminModeSyncToken: string | null = null;

/** Регистрирует обработчик смены режима администратора (например, переподключение WS). */
export function registerAdminModeChangeHandler(handler: AdminModeChangeHandler): () => void {
  changeHandlers.add(handler);
  return () => {
    changeHandlers.delete(handler);
  };
}

/** Уведомляет подписчиков о переключении режима администратора (вкл/выкл/истечение). */
export function notifyAdminModeChanged(): void {
  for (const handler of changeHandlers) {
    handler();
  }
}

/**
 * Дедуплицирует применение токена смены режима админа между вкладками (#2018):
 * возвращает `true`, если этот `accessToken` ещё не обрабатывался, и `false` при дубле.
 */
export function markAdminModeTokenSynced(token: string | null): boolean {
  if (!token) return true;
  if (lastAdminModeSyncToken === token) return false;
  lastAdminModeSyncToken = token;
  return true;
}

/** Сбрасывает маркер дедупликации (для logout и unit-тестов). */
export function resetAdminModeSyncState(): void {
  lastAdminModeSyncToken = null;
}

/**
 * Применяет побочные эффекты межвкладочного перехода режима админа (#2018):
 * срабатывает ТОЛЬКО при фактическом изменении `adminModeUntil` / `adminSupervision`
 * (убирает O(N²) шторм в мультитабе и чистит секретный кэш при `refreshed` от новой вкладки).
 */
export function handleCrossTabAdminModeTransition(
  prevUser: AuthUser,
  nextUser: AuthUser,
  accessToken: string,
  messageType: 'refreshed' | 'admin-mode-changed',
  refreshMe: () => Promise<void>,
): void {
  const prevUntil = prevUser.adminModeUntil ?? null;
  const nextUntil = nextUser.adminModeUntil ?? null;
  const prevSup = prevUser.adminSupervision === true;
  const nextSup = nextUser.adminSupervision === true;
  if (prevUntil === nextUntil && prevSup === nextSup) return;
  if (!markAdminModeTokenSynced(accessToken)) return;
  notifyAdminModeChanged();
  if (!nextUntil || (prevSup && !nextSup)) {
    clearSensitiveAdminCache();
    if (!nextUntil && prevUntil && messageType === 'refreshed') {
      toast.info(ui.auth.adminModeExpiredToast);
    }
  } else {
    void queryClient.invalidateQueries();
  }
  void refreshMe();
}

/**
 * Жёстко очищает непубличный кэш TanStack Query при понижении прав (выход/истечение режима админа):
 * удаляет неактивные запросы из памяти и сбрасывает активные, чтобы открытые секретные проекты
 * и конфиденциальные письма немедленно скрылись без F5 (#2018).
 */
export function clearSensitiveAdminCache(): void {
  const isNonPublic = (query: { meta?: Record<string, unknown> }) =>
    query.meta?.publicSession !== true;
  queryClient.removeQueries({ predicate: isNonPublic, type: 'inactive' });
  void queryClient.resetQueries({ predicate: isNonPublic, type: 'active' });
}

/** Декодированные клиентские claim-ы access-JWT (только для мгновенного обновления UI). */
export interface DecodedAccessJwtClaims {
  email: string | null;
  permissions: string[] | null;
  adm: boolean;
  admExp: number | null;
  admSup: boolean;
}

/** Разбирает payload access-JWT без верификации подписи (для синхронизации прав и режима в UI). */
export function decodeAccessJwtClaims(token: string): DecodedAccessJwtClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const json = new TextDecoder('utf-8').decode(bytes);
    const parsed = JSON.parse(json) as {
      email?: unknown;
      permissions?: unknown;
      adm?: unknown;
      admExp?: unknown;
      admSup?: unknown;
    };
    const email = typeof parsed.email === 'string' && parsed.email.length > 0 ? parsed.email : null;
    const permissions =
      Array.isArray(parsed.permissions) &&
      parsed.permissions.every((item): item is string => typeof item === 'string')
        ? parsed.permissions
        : null;
    const adm = parsed.adm === true;
    const admExp =
      typeof parsed.admExp === 'number' && Number.isFinite(parsed.admExp) ? parsed.admExp : null;
    const admSup = parsed.admSup === true;
    return { email, permissions, adm, admExp, admSup };
  } catch {
    return null;
  }
}

/** Применяет claim-ы access-JWT (`email`, `permissions`, `admExp`, `admSup`) к `AuthUser` без ожидания `/auth/me`. */
export function patchUserFromJwt(user: AuthUser, token: string): AuthUser {
  const claims = decodeAccessJwtClaims(token);
  if (!claims) return user;
  const adminModeUntil =
    claims.adm && claims.admExp !== null ? new Date(claims.admExp * 1000).toISOString() : null;
  return {
    ...user,
    ...(claims.email ? { email: claims.email } : {}),
    ...(claims.permissions ? { permissions: claims.permissions } : {}),
    ...(user.adminModeUntil !== undefined || claims.adm
      ? { adminModeUntil, adminSupervision: claims.adm && claims.admSup }
      : {}),
  };
}

/** Минимальный интерфейс доступа к auth-store для действий режима администратора. */
export interface AdminModeStoreBridge {
  getState: () => {
    status: string;
    accessToken: string | null;
    user: AuthUser | null;
    tryRefresh: (options?: {
      suppressAdminModeToast?: boolean;
      skipAdminModeSideEffects?: boolean;
    }) => Promise<boolean>;
    refreshMe: () => Promise<void>;
  };
  setState: (patch: { status?: 'authenticated'; accessToken?: string; user?: AuthUser }) => void;
}

/** Переключает режим администратора (enable или disable) и синхронизирует все вкладки, кэш и WS. */
export async function switchAdminMode(
  bridge: AdminModeStoreBridge,
  action: 'enable' | 'disable',
  password?: string,
): Promise<void> {
  const actorId = bridge.getState().user?.id ?? null;
  let result: AdminModeStatus;
  try {
    result = await api<AdminModeStatus>(`/auth/admin-mode/${action}`, {
      method: 'POST',
      ...(action === 'enable' ? { body: { password } } : {}),
    });
  } catch (error) {
    // Если клик по «Выйти» пришёл в момент, когда режим на сервере уже истёк/отвалился VPN,
    // `shouldRetryAfter401Code` уже мягко погасил режим и показал тост — не бросаем unhandled rejection.
    if (
      action === 'disable' &&
      error instanceof ApiError &&
      error.code === ErrorCode.AUTH_ADMIN_MODE_EXPIRED
    ) {
      return;
    }
    throw error;
  }
  const current = bridge.getState();
  if (current.status !== 'authenticated' || (actorId !== null && current.user?.id !== actorId)) {
    return;
  }
  const patchedUser = current.user ? patchUserFromJwt(current.user, result.accessToken) : undefined;
  markAdminModeTokenSynced(result.accessToken);
  bridge.setState({
    status: 'authenticated',
    accessToken: result.accessToken,
    ...(patchedUser ? { user: patchedUser } : {}),
  });

  if (action === 'disable') {
    // При выходе из режима админа скрываем секретные данные, переподключаем WS и уведомляем
    // вкладки НЕМЕДЛЕННО, не дожидаясь сетевого `/auth/me` (#2018).
    broadcastAuthTabMessage({
      type: 'admin-mode-changed',
      userId: result.userId,
      accessToken: result.accessToken,
    });
    notifyAdminModeChanged();
    clearSensitiveAdminCache();
    toast.info(ui.auth.adminModeDisabledToast);
    void bridge.getState().refreshMe();
    return;
  }

  // Для включения добираем `/auth/me` как best-effort, затем перепроверяем, что пользователь
  // не успел разлогиниться во время ожидания сетевого ответа.
  try {
    const fresh = await api<AuthUser>('/auth/me', { bearer: result.accessToken });
    const latest = bridge.getState();
    if (
      latest.status === 'authenticated' &&
      latest.user?.id === result.userId &&
      latest.accessToken === result.accessToken
    ) {
      preloadAvatarImage(fresh.avatarUrl);
      bridge.setState({ user: fresh });
    }
  } catch {
    // Игнорируем ошибку добора `/auth/me`: токен и claim-ы уже применены выше.
  }
  const finalState = bridge.getState();
  if (
    finalState.status !== 'authenticated' ||
    finalState.user?.id !== result.userId ||
    finalState.accessToken !== result.accessToken
  ) {
    return;
  }
  broadcastAuthTabMessage({
    type: 'admin-mode-changed',
    userId: result.userId,
    accessToken: result.accessToken,
  });
  notifyAdminModeChanged();
  void queryClient.invalidateQueries();
  toast.success(ui.auth.adminModeEnabledToast);
}

/**
 * Singleflight мягкое понижение прав при `401 AUTH_ADMIN_MODE_EXPIRED` или обнулении таймера (#2018):
 * - проверяет, что сервер действительно снял `adm`-токен (защита от clock skew);
 * - broadcast уже отправлен внутри Web Lock (`tryRefresh`), локально сразу чистит кэш/WS и
 *   фоново добирает `/auth/me` без лишних задержек и повторных тостов.
 */
export function runHandleAdminModeExpired(bridge: AdminModeStoreBridge): Promise<boolean> {
  adminModeExpiredInFlight ??= (async () => {
    try {
      const initial = bridge.getState();
      const actorId = initial.user?.id ?? null;
      if (!actorId || initial.status !== 'authenticated') return false;
      const tokenBefore = initial.accessToken;
      if (
        tokenBefore &&
        decodeAccessJwtClaims(tokenBefore)?.adm !== true &&
        !initial.user?.adminModeUntil
      ) {
        return true;
      }
      const refreshed = await initial.tryRefresh({ skipAdminModeSideEffects: true });
      const after = bridge.getState();
      if (!refreshed || after.status !== 'authenticated' || after.user?.id !== actorId) {
        return false;
      }
      const nextToken = after.accessToken;
      // Clock skew: если часы клиента спешат, сервер всё ещё выдаёт `adm: true` —
      // НЕ показываем ложный тост, НЕ рвём WS и НЕ крутим 1-секундный цикл.
      if (nextToken && decodeAccessJwtClaims(nextToken)?.adm === true) {
        return false;
      }
      if (after.user && (after.user.adminModeUntil || after.user.adminSupervision)) {
        bridge.setState({
          user: { ...after.user, adminModeUntil: null, adminSupervision: false },
        });
      }
      if (markAdminModeTokenSynced(nextToken)) {
        if (nextToken && nextToken !== tokenBefore) {
          broadcastAuthTabMessage({
            type: 'admin-mode-changed',
            userId: actorId,
            accessToken: nextToken,
          });
        }
        notifyAdminModeChanged();
        clearSensitiveAdminCache();
        toast.info(ui.auth.adminModeExpiredToast);
      }
      await bridge.getState().refreshMe();
      return true;
    } finally {
      adminModeExpiredInFlight = null;
    }
  })();
  return adminModeExpiredInFlight;
}
