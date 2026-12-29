import { Inject, Injectable, Optional } from '@nestjs/common';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { AuditRepository } from '../../core/audit/audit.repository.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { AUTH_PROVIDER, type AuthProvider } from './auth-provider.js';
import { AuthRepository, type SessionRow } from './auth.repository.js';
import { changeUserPassword, issueGraceRefreshTokens } from './auth-password-change.helper.js';
import {
  bestEffortRevokeUser,
  classifyPresentedRefreshHash,
  issueSessionTokens,
  loadMeAuthUser,
  loadRefreshIdentity,
  mapActiveSessionRow,
  matchesSessionRefreshHash,
  refreshExpiryDate,
  revokeAllUserSessionsWithOutbox,
  revokeSingleSessionWithOutbox,
  sessionInvalidError,
  type IssuedSession,
} from './auth-session.helper.js';

export type { IssuedSession };
import { IdentityLoader } from './identity.loader.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { PasswordService } from '../../core/crypto/password.service.js';
import {
  IMMUTABLE_MEDIA_BUCKET_SECONDS as AVATAR_BUCKET,
  SignedUrlService,
} from '../../core/crypto/signed-url.service.js';
import { RevokedUsersStore } from './revoked-users.store.js';
import { RefreshGraceCacheService } from './refresh-grace-cache.service.js';
import { TokenService } from './token.service.js';
import { AdminModeService } from './admin-mode.service.js';

/** Окно «гонки» для предыдущего refresh-токена (мультитаб/ретрай — не взлом). */
const REUSE_LEEWAY_MS = 10_000;

/** Потолок попыток CAS-ротации на один refresh (гонка вкладок одной cookie). */
const MAX_ROTATE_ATTEMPTS = 3;

/**
 * Сценарии auth (thin service over AuthProvider + sessions):
 * login → issue, refresh → ротация с reuse-detection, logout/отзывы.
 * HTTP и cookie — только контроллер; Prisma — только репозиторий.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_PROVIDER) private readonly authProvider: AuthProvider,
    private readonly authRepository: AuthRepository,
    private readonly identityLoader: IdentityLoader,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly audit: AuditRepository,
    private readonly loginThrottle: LoginThrottleService,
    private readonly featureFlags: FeatureFlagService,
    private readonly signedUrls: SignedUrlService,
    @Optional() private readonly revokedUsers?: RevokedUsersStore,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly refreshGraceCache?: RefreshGraceCacheService,
    @Optional() private readonly adminMode?: AdminModeService,
  ) {}

  async login(
    email: string,
    password: string,
    ip: string,
    userAgent: string | null,
  ): Promise<IssuedSession> {
    // Пер-аккаунтный троттлинг (OWASP): 10 неудач за 10 минут → пауза.
    // Ответ — тот же INVALID_CREDENTIALS, чтобы не выдавать факт блокировки.
    if (await this.loginThrottle.isLocked(email)) {
      await this.appendLoginAudit('auth.login_throttled', { email }, ip, userAgent);
      throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid email or password');
    }

    // Приглашённый до активации (#101): отдельное понятное сообщение вместо
    // «неверный пароль». Анти-enumeration ослаблен осознанно (O1, README auth):
    // это корпоративный портал, адрес и так известен коллегам.
    const status = await this.authRepository.findStatusByEmail(email);
    if (status?.status === 'invited') {
      await this.loginThrottle.recordFailure(email);
      await this.appendLoginAudit(
        'auth.login_failed',
        { email, reason: 'not_activated' },
        ip,
        userAgent,
      );
      throw new DomainException(ErrorCode.AUTH_ACCOUNT_NOT_ACTIVATED, 'Account is not activated');
    }

    const identity = await this.authProvider.verifyCredentials(email, password);
    if (!identity) {
      await this.loginThrottle.recordFailure(email);
      // Аудит неуспешного входа (перехватчик пишет только успешные ответы).
      await this.appendLoginAudit('auth.login_failed', { email }, ip, userAgent);
      throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid email or password');
    }
    await this.loginThrottle.reset(email);

    const { token, hash } = this.tokenService.generateRefreshToken();
    const session = await this.authRepository.createSession({
      userId: identity.id,
      refreshTokenHash: hash,
      userAgent,
      ip,
      expiresAt: refreshExpiryDate(this.tokenService.config.refreshTtlDays),
    });
    return issueSessionTokens(this.tokenService, session.id, token, identity);
  }

  /**
   * Ротация refresh-токена. Предъявление ПРЕДЫДУЩЕГО (уже сменённого)
   * токена = компрометация: отзыв всей сессии (reuse-detection, подход Auth0).
   */
  async refresh(
    cookieRaw: string | undefined,
    ip: string,
    userAgent: string | null,
  ): Promise<IssuedSession> {
    const parsed = this.tokenService.parseRefreshCookie(cookieRaw);
    if (!parsed) throw sessionInvalidError();
    const presentedHash = this.tokenService.hashRefreshToken(parsed.token);
    const { token, hash } = this.tokenService.generateRefreshToken();

    // Read → check → compare-and-swap. При проигрыше CAS перечитываем сессию:
    // предъявленный токен становится `previousRefreshTokenHash` и в leeway-окне (10 с)
    // отдаётся идемпотентный выигрышный refreshToken из шифрованного Redis-кэша
    // БЕЗ повторной ротации (защита мультитаба и reuse-detection, W1-06).
    for (let attempt = 0; attempt < MAX_ROTATE_ATTEMPTS; attempt++) {
      const session = await this.authRepository.findSessionById(parsed.sessionId);
      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw sessionInvalidError();
      }
      const mode = await this.classifyRefreshToken(session, presentedHash, ip, userAgent);

      // Статус перечитывается на КАЖДОЙ попытке: деактивация между проигрышем
      // CAS и повтором не должна выпустить access-токен (security-ревью #317).
      const resolved = await loadRefreshIdentity({
        session,
        ip,
        userAgent,
        identityLoader: this.identityLoader,
        adminMode: this.adminMode,
      });
      if (!resolved) {
        await this.revokeSingleSession(session.userId, session.id);
        throw sessionInvalidError();
      }
      const { identity, tokenOpts } = resolved;

      if (mode === 'grace') {
        const cachedRefresh = await this.refreshGraceCache?.get(
          session.id,
          presentedHash,
          session.refreshTokenHash,
        );
        if (!cachedRefresh) throw sessionInvalidError(true);
        return issueGraceRefreshTokens({
          session,
          cachedRefresh,
          identity,
          tokenOpts,
          authRepository: this.authRepository,
          identityLoader: this.identityLoader,
          tokenService: this.tokenService,
        });
      }

      // Пишем grace-кэш ДО CAS: ключ `sid:prevHash:newHash` уникален, окно гонки PG↔Redis равно нулю.
      await this.refreshGraceCache?.set(session.id, session.refreshTokenHash, hash, token);
      const nextExpiry = refreshExpiryDate(this.tokenService.config.refreshTtlDays);
      const rotated = tokenOpts?.adminModeUntil
        ? await this.authRepository.rotateSessionIfCurrent(
            session.id,
            session.refreshTokenHash,
            hash,
            nextExpiry,
            undefined,
            tokenOpts.adminModeUntil,
          )
        : await this.authRepository.rotateSessionIfCurrent(
            session.id,
            session.refreshTokenHash,
            hash,
            nextExpiry,
          );
      if (!rotated) continue;

      return issueSessionTokens(this.tokenService, session.id, token, identity, tokenOpts);
    }
    // Сверх потолка — отказ этому запросу без очистки cookie (сессия жива, cookie выдал выигравший).
    throw sessionInvalidError(true);
  }

  private async classifyRefreshToken(
    session: SessionRow,
    presentedHash: string,
    ip: string,
    userAgent: string | null,
  ): Promise<'current' | 'grace'> {
    const kind = classifyPresentedRefreshHash(
      this.tokenService,
      session,
      presentedHash,
      REUSE_LEEWAY_MS,
    );
    if (kind === 'reuse') {
      await this.revokeSingleSession(session.userId, session.id);
      await this.audit.append({
        actorId: session.userId,
        action: 'auth.session_reuse_detected',
        entityType: 'session',
        entityId: session.id,
        ip,
        userAgent: userAgent ?? undefined,
      });
      throw sessionInvalidError();
    }
    if (kind === 'invalid') throw sessionInvalidError();
    return kind;
  }

  /** Logout: отзыв сессии в БД, стоп-листе `sid` Redis и разрыв её WS-сокета (W1-04). */
  async logout(cookieRaw: string | undefined): Promise<void> {
    const parsed = this.tokenService.parseRefreshCookie(cookieRaw);
    if (!parsed) return; // уже вышел / мусорная cookie — идемпотентно ок
    const session = await this.authRepository.findSessionById(parsed.sessionId);
    if (!session || session.revokedAt) return;
    const presentedHash = this.tokenService.hashRefreshToken(parsed.token);
    if (matchesSessionRefreshHash(this.tokenService, session, presentedHash)) {
      await this.revokeSingleSession(session.userId, session.id);
    }
  }

  async logoutAll(userId: string): Promise<void> {
    const revokedIds = await revokeAllUserSessionsWithOutbox({
      userId,
      authRepository: this.authRepository,
      txRunner: this.txRunner,
      eventBus: this.eventBus,
    });
    await bestEffortRevokeUser(this.revokedUsers, userId, revokedIds);
  }

  async listSessions(userId: string, currentSessionId: string | null) {
    const sessions = await this.authRepository.listActiveSessions(userId);
    return sessions.map((row: SessionRow) => mapActiveSessionRow(row, currentSessionId));
  }

  /** Отзыв чужой сессии из списка (свою текущую — только через logout, W1-04). */
  async revokeSession(
    userId: string,
    sessionId: string,
    currentSessionId: string | null,
  ): Promise<void> {
    const normalizedId = sessionId.toLowerCase();
    if (normalizedId === currentSessionId?.toLowerCase()) {
      throw new DomainException(ErrorCode.CONFLICT, 'Use logout to end the current session');
    }
    const session = await this.authRepository.findSessionById(normalizedId);
    if (!session || session.userId !== userId) throw DomainException.notFound('Session not found');
    await this.revokeSingleSession(userId, session.id);
  }

  /** Смена пароля: атомарное обновление пароля, отзыв остальных сессий и событие в outbox. */
  changePassword(
    userId: string,
    oldPassword: string,
    newPassword: string,
    currentSessionId: string | null,
  ): Promise<void> {
    return changeUserPassword({
      userId,
      oldPassword,
      newPassword,
      currentSessionId,
      authRepository: this.authRepository,
      passwordService: this.passwordService,
      txRunner: this.txRunner,
      eventBus: this.eventBus,
      revokedUsers: this.revokedUsers,
    });
  }

  private revokeSingleSession(userId: string, sessionId: string): Promise<void> {
    return revokeSingleSessionWithOutbox({
      userId,
      sessionId,
      authRepository: this.authRepository,
      txRunner: this.txRunner,
      eventBus: this.eventBus,
      revokedUsers: this.revokedUsers,
    });
  }

  getMe(
    userId: string,
    sessionId: string | null = null,
    ip = '',
    userAgent: string | null = null,
  ): Promise<AuthUser> {
    return loadMeAuthUser({
      userId,
      sessionId,
      ip,
      userAgent,
      avatarBucketSeconds: AVATAR_BUCKET,
      identityLoader: this.identityLoader,
      authRepository: this.authRepository,
      featureFlags: this.featureFlags,
      signedUrls: this.signedUrls,
      adminMode: this.adminMode,
    });
  }

  private appendLoginAudit(
    action: string,
    details: Record<string, unknown>,
    ip: string,
    userAgent: string | null,
  ): Promise<void> {
    return this.audit.append({
      actorId: null,
      action,
      details,
      ip,
      userAgent: userAgent ?? undefined,
    });
  }
}
