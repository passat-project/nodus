import { Inject, Injectable, Optional } from '@nestjs/common';
import { DIRECTORY_EVENTS, ErrorCode, type AuthUser } from '@nodus/contracts';

import { AuditRepository } from '../../core/audit/audit.repository.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { companyTimeZone } from '../../core/time/company-time.js';
import { AUTH_PROVIDER, type AuthProvider } from './auth-provider.js';
import { AuthRepository, type SessionRow } from './auth.repository.js';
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

/** Окно «гонки» для предыдущего refresh-токена (мультитаб/ретрай — не взлом). */
const REUSE_LEEWAY_MS = 10_000;

/** Потолок попыток CAS-ротации на один refresh (гонка вкладок одной cookie). */
const MAX_ROTATE_ATTEMPTS = 3;

/** Результат успешной аутентификации/ротации — контроллер ставит cookie. */
export interface IssuedSession {
  sessionId: string;
  refreshToken: string;
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
}

function toAuthUser(identity: {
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
      await this.audit.append({
        actorId: null,
        action: 'auth.login_throttled',
        details: { email },
        ip,
        userAgent: userAgent ?? undefined,
      });
      throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid email or password');
    }

    // Приглашённый до активации (#101): отдельное понятное сообщение вместо
    // «неверный пароль». Анти-enumeration ослаблен осознанно (O1, README auth):
    // это корпоративный портал, адрес и так известен коллегам.
    const status = await this.authRepository.findStatusByEmail(email);
    if (status?.status === 'invited') {
      await this.loginThrottle.recordFailure(email);
      await this.audit.append({
        actorId: null,
        action: 'auth.login_failed',
        details: { email, reason: 'not_activated' },
        ip,
        userAgent: userAgent ?? undefined,
      });
      throw new DomainException(ErrorCode.AUTH_ACCOUNT_NOT_ACTIVATED, 'Account is not activated');
    }

    const identity = await this.authProvider.verifyCredentials(email, password);
    if (!identity) {
      await this.loginThrottle.recordFailure(email);
      // Аудит неуспешного входа (перехватчик пишет только успешные ответы).
      await this.audit.append({
        actorId: null,
        action: 'auth.login_failed',
        details: { email },
        ip,
        userAgent: userAgent ?? undefined,
      });
      throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid email or password');
    }
    await this.loginThrottle.reset(email);

    const { token, hash } = this.tokenService.generateRefreshToken();
    const session = await this.authRepository.createSession({
      userId: identity.id,
      refreshTokenHash: hash,
      userAgent,
      ip,
      expiresAt: this.refreshExpiresAt(),
    });

    const user = toAuthUser(identity);
    const accessToken = await this.tokenService.signAccessToken(user, session.id);
    return {
      sessionId: session.id,
      refreshToken: token,
      accessToken,
      expiresIn: this.tokenService.config.accessTtlSeconds,
      user,
    };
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
    if (!parsed) {
      throw this.sessionInvalid();
    }
    const presentedHash = this.tokenService.hashRefreshToken(parsed.token);
    const { token, hash } = this.tokenService.generateRefreshToken();

    // Read → check → compare-and-swap. При проигрыше CAS перечитываем сессию:
    // предъявленный токен становится `previousRefreshTokenHash` и в leeway-окне (10 с)
    // отдаётся идемпотентный выигрышный refreshToken из шифрованного Redis-кэша
    // БЕЗ повторной ротации (защита мультитаба и reuse-detection, W1-06).
    for (let attempt = 0; attempt < MAX_ROTATE_ATTEMPTS; attempt++) {
      const session = await this.authRepository.findSessionById(parsed.sessionId);
      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw this.sessionInvalid();
      }
      const mode = await this.classifyRefreshToken(session, presentedHash, ip, userAgent);

      // Статус перечитывается на КАЖДОЙ попытке: деактивация между проигрышем
      // CAS и повтором не должна выпустить access-токен (security-ревью #317).
      const identity = await this.identityLoader.load(session.userId);
      if (!identity || identity.status !== 'active') {
        await this.revokeSingleSession(session.userId, session.id);
        throw this.sessionInvalid();
      }

      if (mode === 'grace') {
        const cachedRefresh = await this.refreshGraceCache?.get(
          session.id,
          presentedHash,
          session.refreshTokenHash,
        );
        if (!cachedRefresh) {
          throw this.sessionInvalid();
        }
        const user = toAuthUser(identity);
        const accessToken = await this.tokenService.signAccessToken(user, session.id);
        return {
          sessionId: session.id,
          refreshToken: cachedRefresh,
          accessToken,
          expiresIn: this.tokenService.config.accessTtlSeconds,
          user,
        };
      }

      const expiresAt = this.refreshExpiresAt();
      const rotated = await this.authRepository.rotateSessionIfCurrent(
        session.id,
        session.refreshTokenHash,
        hash,
        expiresAt,
      );
      if (!rotated) continue;

      await this.refreshGraceCache?.set(session.id, session.refreshTokenHash, hash, token);
      const user = toAuthUser(identity);
      const accessToken = await this.tokenService.signAccessToken(user, session.id);
      return {
        sessionId: session.id,
        refreshToken: token,
        accessToken,
        expiresIn: this.tokenService.config.accessTtlSeconds,
        user,
      };
    }
    // Сверх потолка — отказ этому запросу (сессия жива, cookie выдал выигравший).
    throw this.sessionInvalid();
  }

  /**
   * Классифицирует предъявленный refresh-токен: `'current'` (штатная ротация),
   * `'grace'` (предыдущий токен в пределах leeway 10 с — идемпотентный ответ из кэша),
   * либо отзыв всей сессии при reuse за пределами окна (компрометация).
   */
  private async classifyRefreshToken(
    session: SessionRow,
    presentedHash: string,
    ip: string,
    userAgent: string | null,
  ): Promise<'current' | 'grace'> {
    if (
      session.previousRefreshTokenHash &&
      this.tokenService.hashesEqual(presentedHash, session.previousRefreshTokenHash)
    ) {
      const rotatedAgoMs = Date.now() - session.updatedAt.getTime();
      if (rotatedAgoMs > REUSE_LEEWAY_MS) {
        await this.revokeSingleSession(session.userId, session.id);
        await this.audit.append({
          actorId: session.userId,
          action: 'auth.session_reuse_detected',
          entityType: 'session',
          entityId: session.id,
          ip,
          userAgent: userAgent ?? undefined,
        });
        throw this.sessionInvalid();
      }
      return 'grace';
    }
    if (this.tokenService.hashesEqual(presentedHash, session.refreshTokenHash)) {
      return 'current';
    }
    throw this.sessionInvalid();
  }

  /** Logout: отзыв сессии в БД, стоп-листе `sid` Redis и разрыв её WS-сокета (W1-04). */
  async logout(cookieRaw: string | undefined): Promise<void> {
    const parsed = this.tokenService.parseRefreshCookie(cookieRaw);
    if (!parsed) return; // уже вышел / мусорная cookie — идемпотентно ок
    const session = await this.authRepository.findSessionById(parsed.sessionId);
    if (!session || session.revokedAt) return;
    const presentedHash = this.tokenService.hashRefreshToken(parsed.token);
    if (
      this.tokenService.hashesEqual(presentedHash, session.refreshTokenHash) ||
      (session.previousRefreshTokenHash !== null &&
        this.tokenService.hashesEqual(presentedHash, session.previousRefreshTokenHash))
    ) {
      await this.revokeSingleSession(session.userId, session.id);
    }
  }

  async logoutAll(userId: string): Promise<void> {
    await this.authRepository.revokeAllSessions(userId);
    // SEC-06: немедленный отзыв действующих access-токенов и разрыв активных WS-сокетов.
    if (this.revokedUsers) {
      await this.revokedUsers.revoke(userId);
    }
    if (this.eventBus && this.txRunner) {
      await this.txRunner.run((tx) =>
        this.eventBus!.emit(
          tx,
          DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
          { userId },
          { actorId: userId, aggregateType: 'user', aggregateId: userId },
        ),
      );
    }
  }

  async listSessions(userId: string, currentSessionId: string | null) {
    const sessions = await this.authRepository.listActiveSessions(userId);
    return sessions.map((s: SessionRow) => ({
      id: s.id,
      userAgent: s.userAgent,
      ip: s.ip,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      current: s.id === currentSessionId,
    }));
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
    if (!session || session.userId !== userId) {
      throw DomainException.notFound('Session not found');
    }
    await this.revokeSingleSession(userId, session.id);
  }

  /** Смена пароля: атомарное обновление пароля, отзыв остальных сессий и событие в outbox. */
  async changePassword(
    userId: string,
    oldPassword: string,
    newPassword: string,
    currentSessionId: string | null,
  ): Promise<void> {
    const profile = await this.authRepository.findProfileById(userId);
    const credentials = profile
      ? await this.authRepository.findCredentialsByEmail(profile.email)
      : null;
    if (!credentials || credentials.passwordHash === null) {
      throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid password');
    }
    if (!(await this.passwordService.verify(credentials.passwordHash, oldPassword))) {
      throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid password');
    }
    const hash = await this.passwordService.hash(newPassword);
    if (this.txRunner) {
      await this.txRunner.run(async (tx) => {
        await this.authRepository.updatePassword(userId, hash, tx);
        await this.authRepository.revokeAllSessions(userId, currentSessionId ?? undefined, tx);
        if (this.eventBus) {
          await this.eventBus.emit(
            tx,
            DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
            { userId, allowReauth: Boolean(currentSessionId) },
            { actorId: userId, aggregateType: 'user', aggregateId: userId },
          );
        }
      });
    } else {
      await this.authRepository.updatePassword(userId, hash);
      await this.authRepository.revokeAllSessions(userId, currentSessionId ?? undefined);
    }
    // SEC-06 / W1-03: отсечка -1 с гасит прежние access-токены без самоотзыва свежего refresh.
    if (this.revokedUsers) {
      await this.revokedUsers.revoke(userId, new Date(), { marginSeconds: -1 });
    }
  }

  /** Отзывает одиночную сессию в БД + outbox `USER_SESSION_REVOKED` + стоп-лист `sid` в Redis (W1-04). */
  private async revokeSingleSession(userId: string, sessionId: string): Promise<void> {
    if (this.txRunner && this.eventBus) {
      await this.txRunner.run(async (tx) => {
        await this.authRepository.revokeSession(sessionId, tx);
        await this.eventBus!.emit(
          tx,
          DIRECTORY_EVENTS.USER_SESSION_REVOKED,
          { userId, sessionId },
          { actorId: userId, aggregateType: 'session', aggregateId: sessionId },
        );
      });
    } else {
      await this.authRepository.revokeSession(sessionId);
    }
    if (this.revokedUsers) {
      // Best-effort: при сбое Redis сессия уже отозвана в БД, а isRevokedInDb проверит revokedAt.
      await this.revokedUsers.revokeSession(sessionId).catch(() => undefined);
    }
  }

  /** Карточка текущего пользователя: свежие права + включённые модули
   *  (Р14 #52) + подписанный URL своего аватара (#1299). */
  async getMe(userId: string): Promise<AuthUser> {
    const identity = await this.identityLoader.load(userId);
    if (!identity || identity.status !== 'active') throw DomainException.unauthenticated();
    const avatarUrl = identity.avatarFileId
      ? this.signedUrls.fileContentUrl(identity.avatarFileId, { bucketSeconds: AVATAR_BUCKET })
      : null;
    return {
      ...toAuthUser(identity),
      modules: await this.featureFlags.enabledModules(),
      companyTimezone: companyTimeZone(),
      departmentId: identity.departmentId ?? null,
      avatarUrl,
    };
  }

  private refreshExpiresAt(): Date {
    return new Date(Date.now() + this.tokenService.config.refreshTtlDays * 24 * 60 * 60 * 1000);
  }

  private sessionInvalid(): DomainException {
    return new DomainException(ErrorCode.AUTH_SESSION_INVALID, 'Session expired or revoked');
  }
}
