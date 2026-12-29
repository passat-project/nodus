import { DIRECTORY_EVENTS, ErrorCode, type AuthUser } from '@nodus/contracts';

import { companyTimeZone } from '../../core/time/company-time.js';
import type { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import type { AdminModeService } from './admin-mode.service.js';
import type { AuthRepository, SessionRow } from './auth.repository.js';
import type { IdentityLoader } from './identity.loader.js';
import type { RevokedUsersStore } from './revoked-users.store.js';
import type { SignAccessTokenOptions, TokenService } from './token.service.js';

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

/** Возвращает доменную ошибку недействительной или отозванной сессии.
 *  `preserveCookie: true` сохраняет httpOnly cookie при живой сессии (гонка мультитаба). */
export function sessionInvalidError(preserveCookie = false): DomainException {
  return new DomainException(
    ErrorCode.AUTH_SESSION_INVALID,
    'Session expired or revoked',
    preserveCookie ? { preserveCookie: true } : undefined,
  );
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

/** Выписывает свежий access-токен и собирает ответ `IssuedSession` (с учётом остатка режима админа #2018). */
export async function issueSessionTokens(
  tokenService: TokenService,
  sessionId: string,
  refreshToken: string,
  identity: Parameters<typeof toAuthUser>[0],
  options?: SignAccessTokenOptions,
): Promise<IssuedSession> {
  const user = toAuthUser(identity);
  const accessToken = await tokenService.signAccessToken(user, sessionId, options);
  const expiresIn =
    typeof tokenService.effectiveAccessTtlSeconds === 'function'
      ? tokenService.effectiveAccessTtlSeconds(options)
      : tokenService.config.accessTtlSeconds;
  return {
    sessionId,
    refreshToken,
    accessToken,
    expiresIn,
    user,
  };
}

/** Вычисляет срок истечения refresh-сессии в днях от текущего момента. */
export function refreshExpiryDate(refreshTtlDays: number): Date {
  return new Date(Date.now() + refreshTtlDays * 24 * 60 * 60 * 1000);
}

/** Best-effort запись отзыва пользователя и конкретных `sid` в Redis после коммита транзакции. */
export async function bestEffortRevokeUser(
  revokedUsers: RevokedUsersStore | undefined,
  userId: string,
  revokedIds: readonly string[],
  options?: { marginSeconds?: number },
): Promise<void> {
  if (!revokedUsers) return;
  const revokeCall = options
    ? revokedUsers.revoke(userId, new Date(), options)
    : revokedUsers.revoke(userId);
  await revokeCall.catch(() => undefined);
  for (const sid of revokedIds) {
    await revokedUsers.revokeSession(sid).catch(() => undefined);
  }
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

/** Паттерн UUID v4/v7 для отсечения синтетических/невалидных `sid` до запроса в PostgreSQL. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Собирает ответ `GET /auth/me` с учётом режима администратора, модулей и подписанного аватара (#2018). */
export async function loadMeAuthUser(params: {
  userId: string;
  sessionId: string | null;
  ip: string;
  userAgent: string | null;
  avatarBucketSeconds: number;
  identityLoader: IdentityLoader;
  authRepository: Pick<AuthRepository, 'findSessionById'>;
  featureFlags: FeatureFlagService;
  signedUrls: SignedUrlService;
  adminMode?: AdminModeService;
}): Promise<AuthUser> {
  const baseIdentity = await params.identityLoader.load(params.userId);
  if (!baseIdentity || baseIdentity.status !== 'active') throw DomainException.unauthenticated();

  let adminMode = false;
  let adminModeUntil: Date | null = null;
  let supervision = false;

  if (
    params.sessionId &&
    UUID_RE.test(params.sessionId) &&
    params.adminMode &&
    typeof params.authRepository.findSessionById === 'function'
  ) {
    const session = await params.authRepository.findSessionById(params.sessionId);
    if (
      session &&
      session.userId === params.userId &&
      !session.revokedAt &&
      session.expiresAt > new Date()
    ) {
      const resolved = await params.adminMode.resolveSessionAdminMode(
        session,
        baseIdentity.email,
        baseIdentity.canElevateAdmin === true,
        params.ip,
        params.userAgent,
      );
      adminMode = resolved.adminMode;
      adminModeUntil = resolved.adminModeUntil;
      supervision = resolved.supervision;
    }
  }

  const identity = adminMode
    ? await params.identityLoader.load(params.userId, undefined, { adminMode: true, supervision })
    : baseIdentity;
  if (!identity || identity.status !== 'active') throw DomainException.unauthenticated();

  const avatarUrl = identity.avatarFileId
    ? params.signedUrls.fileContentUrl(identity.avatarFileId, {
        bucketSeconds: params.avatarBucketSeconds,
      })
    : null;
  return {
    ...toAuthUser(identity),
    modules: await params.featureFlags.enabledModules(),
    companyTimezone: companyTimeZone(),
    departmentId: identity.departmentId ?? null,
    avatarUrl,
    ...(typeof identity.canElevateAdmin === 'boolean'
      ? {
          canElevateAdmin: identity.canElevateAdmin,
          adminModeUntil: adminModeUntil ? adminModeUntil.toISOString() : null,
          adminSupervision: supervision,
        }
      : {}),
  };
}

/**
 * Загружает свежую учётку при `refresh` с учётом состояния режима администратора на сессии (#2018).
 * Возвращает `null`, если пользователь неактивен (вызывающий отзывает сессию).
 */
export async function loadRefreshIdentity(params: {
  session: SessionRow;
  ip: string;
  userAgent: string | null;
  identityLoader: IdentityLoader;
  adminMode?: AdminModeService;
}): Promise<{
  identity: NonNullable<Awaited<ReturnType<IdentityLoader['load']>>>;
  tokenOpts?: SignAccessTokenOptions;
} | null> {
  const baseIdentity = await params.identityLoader.load(params.session.userId);
  if (!baseIdentity || baseIdentity.status !== 'active') return null;
  const adminState = params.adminMode
    ? await params.adminMode.resolveSessionAdminMode(
        params.session,
        baseIdentity.email,
        baseIdentity.canElevateAdmin === true,
        params.ip,
        params.userAgent,
      )
    : { adminMode: false, adminModeUntil: null, supervision: false };
  const identity = adminState.adminMode
    ? await params.identityLoader.load(params.session.userId, undefined, {
        adminMode: true,
        supervision: adminState.supervision,
      })
    : baseIdentity;
  if (!identity || identity.status !== 'active') return null;
  const tokenOpts = adminState.adminMode
    ? { adminModeUntil: adminState.adminModeUntil, adminSupervision: adminState.supervision }
    : undefined;
  return { identity, tokenOpts };
}

/**
 * Классифицирует предъявленный refresh-токен: `'current'` (штатная ротация),
 * `'grace'` (предыдущий токен в пределах leeway — идемпотентный ответ из кэша),
 * либо `'reuse'` (компрометация за пределами окна).
 */
export function classifyPresentedRefreshHash(
  tokenService: TokenService,
  session: Pick<SessionRow, 'refreshTokenHash' | 'previousRefreshTokenHash' | 'updatedAt'>,
  presentedHash: string,
  reuseLeewayMs: number,
): 'current' | 'grace' | 'reuse' | 'invalid' {
  if (
    session.previousRefreshTokenHash &&
    tokenService.hashesEqual(presentedHash, session.previousRefreshTokenHash)
  ) {
    return Date.now() - session.updatedAt.getTime() > reuseLeewayMs ? 'reuse' : 'grace';
  }
  return tokenService.hashesEqual(presentedHash, session.refreshTokenHash) ? 'current' : 'invalid';
}

/** Отзывает одиночную сессию в БД + outbox `USER_SESSION_REVOKED` + стоп-лист `sid` в Redis (W1-04). */
export async function revokeSingleSessionWithOutbox(params: {
  userId: string;
  sessionId: string;
  authRepository: Pick<AuthRepository, 'revokeSession'>;
  txRunner?: TransactionRunner;
  eventBus?: EventBus;
  revokedUsers?: RevokedUsersStore;
}): Promise<void> {
  if (params.txRunner && params.eventBus) {
    await params.txRunner.run(async (tx) => {
      await params.authRepository.revokeSession(params.sessionId, tx);
      await params.eventBus!.emit(
        tx,
        DIRECTORY_EVENTS.USER_SESSION_REVOKED,
        { userId: params.userId, sessionId: params.sessionId },
        { actorId: params.userId, aggregateType: 'session', aggregateId: params.sessionId },
      );
    });
  } else {
    await params.authRepository.revokeSession(params.sessionId);
  }
  await params.revokedUsers?.revokeSession(params.sessionId).catch(() => undefined);
}

/** Отзывает все сессии пользователя (с опциональным исключением `exceptSessionId`) + outbox. */
export async function revokeAllUserSessionsWithOutbox(params: {
  userId: string;
  exceptSessionId?: string;
  authRepository: Pick<AuthRepository, 'revokeAllSessions'>;
  txRunner?: TransactionRunner;
  eventBus?: EventBus;
}): Promise<string[]> {
  if (params.txRunner && params.eventBus) {
    return params.txRunner.run(async (tx) => {
      const ids =
        (await params.authRepository.revokeAllSessions(
          params.userId,
          params.exceptSessionId,
          tx,
        )) ?? [];
      await params.eventBus!.emit(
        tx,
        DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
        { userId: params.userId, revokedSessionIds: ids },
        { actorId: params.userId, aggregateType: 'user', aggregateId: params.userId },
      );
      return ids;
    });
  }
  return (
    (await params.authRepository.revokeAllSessions(params.userId, params.exceptSessionId)) ?? []
  );
}
