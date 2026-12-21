import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { SessionRow } from './auth.repository.js';
import type { TokenService } from './token.service.js';

/** Преобразует данные загруженного профиля в публичный объект `AuthUser`. */
export function toAuthUser(identity: {
  id: string;
  email: string;
  displayName: string;
  permissions: string[];
}): AuthUser {
  return {
    id: identity.id,
    email: identity.email,
    displayName: identity.displayName,
    permissions: identity.permissions,
  };
}

/** Возвращает доменную ошибку недействительной или отозванной сессии. */
export function sessionInvalidError(): DomainException {
  return new DomainException(ErrorCode.AUTH_SESSION_INVALID, 'Session expired or revoked');
}

/** Форматирует строку активной сессии для ответа `GET /auth/sessions`. */
export function mapActiveSessionRow(row: SessionRow, currentSessionId: string | null) {
  return {
    id: row.id,
    userAgent: row.userAgent,
    ip: row.ip,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    current: row.id === currentSessionId,
  };
}

/** Результат успешной аутентификации/ротации — контроллер ставит cookie. */
export interface IssuedSession {
  sessionId: string;
  refreshToken: string;
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
}

/** Выписывает свежий access-токен и собирает ответ `IssuedSession`. */
export async function issueSessionTokens(
  tokenService: TokenService,
  sessionId: string,
  refreshToken: string,
  identity: Parameters<typeof toAuthUser>[0],
): Promise<IssuedSession> {
  const user = toAuthUser(identity);
  const accessToken = await tokenService.signAccessToken(user, sessionId);
  return {
    sessionId,
    refreshToken,
    accessToken,
    expiresIn: tokenService.config.accessTtlSeconds,
    user,
  };
}

/** Вычисляет срок истечения refresh-сессии в днях от текущего момента. */
export function refreshExpiryDate(refreshTtlDays: number): Date {
  return new Date(Date.now() + refreshTtlDays * 24 * 60 * 60 * 1000);
}

/** Проверяет, совпадает ли хеш предъявленного токена с текущим или предыдущим токеном сессии. */
export function matchesSessionRefreshHash(
  tokenService: TokenService,
  session: Pick<SessionRow, 'refreshTokenHash' | 'previousRefreshTokenHash'>,
  presentedHash: string,
): boolean {
  return (
    tokenService.hashesEqual(presentedHash, session.refreshTokenHash) ||
    (session.previousRefreshTokenHash !== null &&
      tokenService.hashesEqual(presentedHash, session.previousRefreshTokenHash))
  );
}
