import { ErrorCode } from '@nodus/contracts';

import { decodeAccessJwtClaims } from './auth-admin-mode.js';
import { useAuthStore } from './auth-store.js';

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Актёр на старте логического запроса (защита от подмены аккаунта между 401 и refresh, #747). */
export function sessionActorId(): string | null {
  return useAuthStore.getState().user?.id ?? null;
}

/**
 * После 401 проверяет, не обновился ли уже accessToken параллельным запросом или
 * соседней вкладкой (W1-06).
 */
async function ensureFreshTokenAfter401(
  sentToken: string | null,
  actorId: string | null,
): Promise<boolean> {
  if (sessionActorId() !== actorId) return false;
  const currentToken = useAuthStore.getState().accessToken;
  if (sentToken !== null && currentToken !== null && currentToken !== sentToken) {
    return true;
  }
  const refreshed = await useAuthStore.getState().tryRefresh();
  return refreshed && sessionActorId() === actorId;
}

/** Безопасно извлекает код ошибки из 401-ответа без потребления основного потока тела. */
async function peekErrorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as { code?: unknown } | null;
    return typeof body?.code === 'string' ? body.code : null;
  } catch {
    return null;
  }
}

/** Единая обработка HTTP 401 по известному `code` (для XHR `apiUpload`, #2018, W1-06). */
export async function shouldRetryAfter401Code(
  code: string | null,
  method: string,
  sentToken: string | null,
  actorId: string | null,
): Promise<boolean> {
  if (code === ErrorCode.AUTH_INVALID_CREDENTIALS) {
    return false;
  }
  if (code === ErrorCode.AUTH_ADMIN_MODE_EXPIRED) {
    // Если параллельный запрос или соседняя вкладка уже понизили токен со старого `adm`-JWT,
    // не запускаем повторный refresh/тост/WS-реконнект для запоздалого 401 (#2018).
    const currentToken = useAuthStore.getState().accessToken;
    if (
      sentToken !== null &&
      currentToken !== null &&
      currentToken !== sentToken &&
      decodeAccessJwtClaims(currentToken)?.adm !== true
    ) {
      return !MUTATION_METHODS.has(method) && sessionActorId() === actorId;
    }
    const downgraded = await useAuthStore.getState().handleAdminModeExpired();
    return downgraded && !MUTATION_METHODS.has(method) && sessionActorId() === actorId;
  }
  return ensureFreshTokenAfter401(sentToken, actorId);
}

/**
 * Единая обработка HTTP 401 (#2018, W1-06):
 * - `AUTH_INVALID_CREDENTIALS` — ошибка ввода пароля (`enable`/`changePassword`): без refresh и повтора;
 * - `AUTH_ADMIN_MODE_EXPIRED` — мягкое понижение режима админа (singleflight); повтор ТОЛЬКО для GET/HEAD;
 * - прочие 401 — стандартный refresh + повтор.
 */
export async function shouldRetryAfter401(
  response: Response,
  method: string,
  sentToken: string | null,
  actorId: string | null,
): Promise<boolean> {
  return shouldRetryAfter401Code(await peekErrorCode(response), method, sentToken, actorId);
}
