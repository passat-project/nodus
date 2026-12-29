import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AuthUser } from '@nodus/contracts';

import { getAuthConfig, type AuthConfig } from './auth.config.js';

/** Payload access-JWT: самодостаточный AuthUser + id сессии + флаги режима администратора (#2018). */
export interface AccessTokenPayload {
  sub: string;
  email: string;
  displayName: string;
  permissions: string[];
  /** Сессия, которой выдан токен (для отзыва цепочки). */
  sid: string;
  /** Момент выпуска (секунды epoch) — ставит jsonwebtoken; стоп-лист #333. */
  iat?: number;
  /** Активен ли «Режим администратора» для данного токена (#2018). */
  adm?: true;
  /** Момент истечения режима администратора в секундах Unix epoch (#2018). */
  admExp?: number;
  /** Активен ли серверный надзор (`ADMIN_SUPERVISION_EMAILS`) в этом токене (#2018). */
  admSup?: true;
}

/** Дополнительные опции подписи access-JWT при активном «Режиме администратора» (#2018). */
export interface SignAccessTokenOptions {
  /** Момент окончания режима администратора; ограничивает TTL токена сверху. */
  adminModeUntil?: Date | null;
  /** Включён ли серверный надзор (`ADMIN_SUPERVISION_EMAILS`). */
  adminSupervision?: boolean;
}

/**
 * Токены: access — JWT (15 мин, stateless), refresh — opaque random в
 * httpOnly-cookie формата `<sessionId>.<token>`; в БД — только SHA-256 хэши.
 * Формат с sessionId позволяет искать сессию по PK без индекса по хэшу.
 */
@Injectable()
export class TokenService {
  readonly config: AuthConfig;

  constructor(private readonly jwt: JwtService) {
    this.config = getAuthConfig();
  }

  /** Вычисляет фактический TTL access-JWT в секундах с учётом остатка «Режима администратора» (#2018). */
  effectiveAccessTtlSeconds(options?: SignAccessTokenOptions): number {
    if (!options?.adminModeUntil) return this.config.accessTtlSeconds;
    const remaining = Math.floor((options.adminModeUntil.getTime() - Date.now()) / 1000);
    return Math.max(1, Math.min(this.config.accessTtlSeconds, remaining));
  }

  signAccessToken(
    user: AuthUser,
    sessionId: string,
    options?: SignAccessTokenOptions,
  ): Promise<string> {
    const adminModeUntil = options?.adminModeUntil ?? null;
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      displayName: user.displayName,
      permissions: user.permissions,
      sid: sessionId,
      ...(adminModeUntil
        ? {
            adm: true as const,
            admExp: Math.floor(adminModeUntil.getTime() / 1000),
            ...(options?.adminSupervision ? { admSup: true as const } : {}),
          }
        : {}),
    };
    return this.jwt.signAsync(payload, {
      algorithm: 'HS256',
      expiresIn: this.effectiveAccessTtlSeconds(options),
    });
  }

  verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    return this.jwt.verifyAsync<AccessTokenPayload>(token, { algorithms: ['HS256'] });
  }

  /** Новая refresh-пара: сырой токен (в cookie) и его хэш (в БД). */
  generateRefreshToken(): { token: string; hash: string } {
    const token = randomBytes(64).toString('base64url');
    return { token, hash: this.hashRefreshToken(token) };
  }

  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Constant-time сравнение хэшей (защита от timing-атак на сессии). */
  hashesEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
  }

  /** Строгий формат UUID для `sessionId` в cookie (защита от Prisma P2023 / HTTP 400, W1-05). */
  private static readonly SESSION_ID_UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /** Разбор cookie `<sessionId>.<token>`; null — мусор/невалидный UUID, а не сессия (W1-05). */
  parseRefreshCookie(raw: string | undefined): { sessionId: string; token: string } | null {
    if (!raw) return null;
    const dot = raw.indexOf('.');
    if (dot <= 0 || dot === raw.length - 1) return null;
    const rawSessionId = raw.slice(0, dot);
    const token = raw.slice(dot + 1);
    if (
      !TokenService.SESSION_ID_UUID_RE.test(rawSessionId) ||
      token.includes('.') ||
      /\s/.test(token)
    ) {
      return null;
    }
    return { sessionId: rawSessionId.toLowerCase(), token };
  }
}
