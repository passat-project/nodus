import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ADMIN_MODE_TTL_SECONDS,
  ErrorCode,
  SystemRole,
  type AdminModeStatus,
} from '@nodus/contracts';

import { AuditRepository } from '../../core/audit/audit.repository.js';
import { PasswordService } from '../../core/crypto/password.service.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { AdminModeConfig } from './admin-mode.config.js';
import { AuthRepository, type SessionRow } from './auth.repository.js';
import { sessionInvalidError, toAuthUser } from './auth-session.helper.js';
import { IdentityLoader } from './identity.loader.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { RevokedUsersStore } from './revoked-users.store.js';
import { TokenService, type AccessTokenPayload } from './token.service.js';

/** Строгий UUID-формат для защиты SQL `::uuid` при проверке `payload.sid`. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Результат проверки состояния режима администратора на живой сессии. */
export interface ResolvedSessionAdminMode {
  adminMode: boolean;
  adminModeUntil: Date | null;
  supervision: boolean;
}

/**
 * Сервис временного «Режима администратора» и серверного надзора (#2018):
 * - включение по паролю и `ADMIN_ALLOWED_CIDRS` строго на 60 минут без продления;
 * - немедленное выключение с записью `nodus:auth:admin-off:<sid>` в Redis;
 * - единая проверка 5 условий `adm`-токена на каждом запросе (`JwtAuthGuard` и `/api/docs*`).
 */
@Injectable()
export class AdminModeService {
  constructor(
    private readonly config: AdminModeConfig,
    private readonly authRepository: AuthRepository,
    private readonly identityLoader: IdentityLoader,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly loginThrottle: LoginThrottleService,
    private readonly audit: AuditRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    @Optional() private readonly revokedUsers?: RevokedUsersStore,
  ) {}

  /** Включает «Режим администратора» на 60 минут для текущей сессии (`POST /auth/admin-mode/enable`). */
  async enable(
    userId: string,
    sessionId: string | null,
    password: string,
    ip: string,
    userAgent: string | null,
  ): Promise<AdminModeStatus> {
    if (!sessionId || !UUID_RE.test(sessionId)) {
      throw sessionInvalidError();
    }
    const session = await this.authRepository.findSessionById(sessionId);
    if (
      !session ||
      session.userId !== userId ||
      session.revokedAt ||
      session.expiresAt <= new Date()
    ) {
      throw sessionInvalidError();
    }

    const roles = await this.membership.effectiveRoles(userId, undefined, {
      fresh: true,
      bypassSecurityContext: true,
    });
    if (!roles.some((role) => role.code === SystemRole.ADMIN)) {
      throw new DomainException(
        ErrorCode.AUTH_ADMIN_MODE_FORBIDDEN,
        'User does not hold administrator role',
      );
    }

    if (!this.config.isIpAllowed(ip)) {
      await this.appendAudit(userId, 'auth.admin_mode_failed', sessionId, ip, userAgent, {
        reason: 'network_denied',
      });
      throw new DomainException(
        ErrorCode.AUTH_ADMIN_MODE_NETWORK_DENIED,
        'Admin mode is allowed only from corporate network or VPN',
      );
    }

    // Изолированный ключ троттлинга: ошибки пароля в админке не блокируют обычный логин.
    const throttleKey = `admin-mode:${userId.toLowerCase()}`;
    if (await this.loginThrottle.isLocked(throttleKey)) {
      await this.appendAudit(userId, 'auth.admin_mode_throttled', sessionId, ip, userAgent);
      throw new DomainException(ErrorCode.RATE_LIMITED, 'Too many admin mode password attempts');
    }

    const profile = await this.authRepository.findProfileById(userId);
    const credentials = profile
      ? await this.authRepository.findCredentialsByEmail(profile.email)
      : null;
    if (
      !credentials ||
      credentials.status !== 'active' ||
      credentials.passwordHash === null ||
      !(await this.passwordService.verify(credentials.passwordHash, password))
    ) {
      await this.loginThrottle.recordFailure(throttleKey);
      await this.appendAudit(userId, 'auth.admin_mode_failed', sessionId, ip, userAgent, {
        reason: 'invalid_password',
      });
      throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid password');
    }

    await this.loginThrottle.reset(throttleKey);

    // Повторно проверяем свежую роль `admin` ПОСЛЕ Argon2id (100-300 мс) до записи в БД (#2018).
    const supervision = this.config.isSupervisionEmail(credentials.email);
    const identity = await this.identityLoader.load(userId, undefined, {
      adminMode: true,
      supervision,
    });
    if (!identity || identity.status !== 'active') {
      throw sessionInvalidError();
    }
    if (identity.canElevateAdmin !== true) {
      throw new DomainException(
        ErrorCode.AUTH_ADMIN_MODE_FORBIDDEN,
        'User does not hold administrator role',
      );
    }

    // Округляем до целых секунд, чтобы `sessions.admin_elevated_until` и JWT `admExp` совпадали 1:1.
    const untilSec = Math.floor(Date.now() / 1000) + ADMIN_MODE_TTL_SECONDS;
    const until = new Date(untilSec * 1000);
    const elevated =
      typeof this.authRepository.elevateSessionAdminMode === 'function'
        ? await this.authRepository.elevateSessionAdminMode(sessionId, userId, until)
        : (await this.authRepository.setSessionAdminElevatedUntil(sessionId, until), true);
    if (!elevated) {
      throw sessionInvalidError();
    }
    await this.revokedUsers?.setAdminModeExp(sessionId, untilSec).catch(() => undefined);

    const tokenOpts = { adminModeUntil: until, adminSupervision: supervision };
    const accessToken = await this.tokenService.signAccessToken(
      toAuthUser(identity),
      sessionId,
      tokenOpts,
    );
    const expiresIn = this.tokenService.effectiveAccessTtlSeconds(tokenOpts);

    await this.appendAudit(userId, 'auth.admin_mode_enabled', sessionId, ip, userAgent, {
      adminMode: true,
      adminModeUntil: until.toISOString(),
      ...(supervision ? { adminSupervision: true } : {}),
    });

    return {
      accessToken,
      expiresIn,
      userId,
      adminModeUntil: until.toISOString(),
      adminSupervision: supervision,
    };
  }

  /** Немедленно выключает «Режим администратора» для текущей сессии (`POST /auth/admin-mode/disable`). */
  async disable(
    userId: string,
    sessionId: string | null,
    ip: string,
    userAgent: string | null,
  ): Promise<AdminModeStatus> {
    if (!sessionId || !UUID_RE.test(sessionId)) {
      throw sessionInvalidError();
    }
    const session = await this.authRepository.findSessionById(sessionId);
    if (
      !session ||
      session.userId !== userId ||
      session.revokedAt ||
      session.expiresAt <= new Date()
    ) {
      throw sessionInvalidError();
    }

    await this.authRepository.setSessionAdminElevatedUntil(sessionId, null);
    await this.revokedUsers?.setAdminModeOff(sessionId).catch(() => undefined);

    const identity = await this.identityLoader.load(userId, undefined, {
      adminMode: false,
      supervision: false,
    });
    if (!identity || identity.status !== 'active') {
      throw sessionInvalidError();
    }

    const accessToken = await this.tokenService.signAccessToken(toAuthUser(identity), sessionId);
    await this.appendAudit(userId, 'auth.admin_mode_disabled', sessionId, ip, userAgent);

    return {
      accessToken,
      expiresIn: this.tokenService.config.accessTtlSeconds,
      userId,
      adminModeUntil: null,
      adminSupervision: false,
    };
  }

  /**
   * Вычисляет активен ли режим администратора на сессии (`refresh` и `/auth/me`).
   * Если флаг стоял, но срок истёк / сеть вне CIDR / роль `admin` снята — атомарно
   * обнуляет `sessions.admin_elevated_until` и однократно пишет аудит `auth.admin_mode_expired`.
   */
  async resolveSessionAdminMode(
    session: SessionRow,
    email: string,
    hasAdminRole: boolean,
    ip: string,
    userAgent: string | null,
  ): Promise<ResolvedSessionAdminMode> {
    const until = session.adminElevatedUntil ?? null;
    if (!until) {
      return { adminMode: false, adminModeUntil: null, supervision: false };
    }
    const now = new Date();
    const expired = until <= now;
    const networkAllowed = this.config.isIpAllowed(ip);
    if (expired || !networkAllowed || !hasAdminRole) {
      const reason = !hasAdminRole
        ? 'role_revoked'
        : !networkAllowed
          ? 'network_denied'
          : 'expired';
      await this.expireSessionAdminMode(session.userId, session.id, reason, ip, userAgent);
      return { adminMode: false, adminModeUntil: null, supervision: false };
    }
    return {
      adminMode: true,
      adminModeUntil: until,
      supervision: this.config.isSupervisionEmail(email),
    };
  }

  /**
   * Проверяет 5 условий активного `adm`-токена на каждом HTTP-запросе (`JwtAuthGuard`, `/api/docs*`).
   * При нарушении ставит `admin-off:<sid>` в Redis, атомарно обнуляет сессию в БД (с
   * дедуплицированным аудитом `auth.admin_mode_expired`) и бросает `401 AUTH_ADMIN_MODE_EXPIRED`.
   */
  async verifyActiveAdminToken(
    payload: Pick<AccessTokenPayload, 'sub' | 'email' | 'iat' | 'adm' | 'admExp' | 'admSup'> & {
      sid?: string;
    },
    ip: string,
    userAgent: string | null,
  ): Promise<void> {
    if (payload.adm !== true) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const sid = typeof payload.sid === 'string' && UUID_RE.test(payload.sid) ? payload.sid : null;
    const validExp = typeof payload.admExp === 'number' && Number.isFinite(payload.admExp);

    if (!sid || !validExp) {
      throw new DomainException(ErrorCode.AUTH_ADMIN_MODE_EXPIRED, 'Admin mode token invalid');
    }

    let failureReason: string | null = null;
    if (payload.admExp! <= nowSec) {
      failureReason = 'expired';
    } else if (!this.config.isIpAllowed(ip)) {
      failureReason = 'network_denied';
    } else if (payload.admSup === true && !this.config.isSupervisionEmail(payload.email)) {
      failureReason = 'supervision_revoked';
    } else {
      const roles = await this.membership.effectiveRoles(payload.sub, undefined, {
        bypassSecurityContext: true,
      });
      if (!roles.some((role) => role.code === SystemRole.ADMIN)) {
        failureReason = 'role_revoked';
      } else if (this.revokedUsers) {
        const check = await this.revokedUsers.isAdminSessionValid(sid, payload.admExp!);
        if (!check.valid) {
          // Сессия уже выключена в Redis/БД или токен от предыдущего окна активации —
          // не делаем лишних Redis/PG записей и не затираем новое активное окно (#2018).
          throw new DomainException(
            ErrorCode.AUTH_ADMIN_MODE_EXPIRED,
            'Admin mode expired or revoked',
          );
        }
      }
    }

    if (failureReason !== null) {
      await this.expireSessionAdminMode(payload.sub, sid, failureReason, ip, userAgent);
      throw new DomainException(ErrorCode.AUTH_ADMIN_MODE_EXPIRED, 'Admin mode expired or revoked');
    }
  }

  /** Ставит маркер отзыва в Redis + атомарно сбрасывает БД-колонку (1 запись аудита на событие). */
  private async expireSessionAdminMode(
    userId: string,
    sessionId: string,
    reason: string,
    ip: string,
    userAgent: string | null,
  ): Promise<void> {
    await this.revokedUsers?.setAdminModeOff(sessionId).catch(() => undefined);
    const cleared = await this.authRepository
      .clearSessionAdminElevatedUntilIfSet(sessionId)
      .catch(() => false);
    if (cleared) {
      await this.appendAudit(userId, 'auth.admin_mode_expired', sessionId, ip, userAgent, {
        reason,
      }).catch(() => undefined);
    }
  }

  /** Единая запись аудита событий сессии режима администратора (#2018). */
  private appendAudit(
    actorId: string,
    action: string,
    entityId: string,
    ip: string,
    userAgent: string | null,
    details?: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.append({
      actorId,
      action,
      entityType: 'session',
      entityId,
      ...(details ? { details } : {}),
      ip,
      userAgent: userAgent ?? undefined,
    });
  }
}
