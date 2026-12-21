import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { AuthUser } from '@nodus/contracts';

import { REQUEST_USER_KEY } from '../../core/decorators/get-user.decorator.js';

/** Ключ верифицированного `sid` из access-JWT в объекте запроса Fastify. */
export const REQUEST_SESSION_ID_KEY = 'authSessionId';
import { IS_PUBLIC_KEY } from '../../core/decorators/public.decorator.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  REQUEST_VERIFIED_TOKEN_KEY,
  type RequestVerifiedTokenCache,
} from '../../core/http/verified-token-cache.js';
import { RevokedUsersStore } from './revoked-users.store.js';
import { TokenService, type AccessTokenPayload } from './token.service.js';

/**
 * Глобальная аутентификация (default-deny, I8): каждый маршрут требует
 * валидный access-JWT, кроме помеченных `@Public()`. Верификация stateless
 * (подпись+срок) + стоп-лист уволенных в Redis (#333): токен, выданный до
 * деактивации владельца, отвергается сразу, не дожидаясь TTL (≤15 мин) —
 * README модуля. Кладёт AuthUser в request
 * (REQUEST_USER_KEY) для `@GetUser()` и PermissionGuard.
 *
 * Регистрация — APP_GUARD в AppModule ПЕРЕД PermissionGuard.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly tokenService: TokenService,
    private readonly reflector: Reflector,
    private readonly revokedUsers: RevokedUsersStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const token = this.extractBearer(request);
    if (!token) {
      throw DomainException.unauthenticated();
    }

    let payload: AccessTokenPayload;
    const reqWithCache = request as FastifyRequest & {
      [REQUEST_VERIFIED_TOKEN_KEY]?: RequestVerifiedTokenCache;
    };
    const cached = reqWithCache[REQUEST_VERIFIED_TOKEN_KEY];
    if (cached && cached.token === token && cached.payload && !cached.error) {
      payload = cached.payload as AccessTokenPayload;
    } else {
      try {
        payload = await this.tokenService.verifyAccessToken(token);
      } catch {
        throw DomainException.unauthenticated('Access token expired or invalid');
      }
      if (await this.revokedUsers.isRevoked(payload.sub, payload.iat, payload.sid)) {
        throw DomainException.unauthenticated('Access token revoked');
      }
    }

    const user: AuthUser = {
      id: payload.sub,
      email: payload.email,
      displayName: payload.displayName,
      permissions: payload.permissions,
    };
    const enrichedRequest = request as FastifyRequest & {
      [REQUEST_USER_KEY]?: AuthUser;
      [REQUEST_SESSION_ID_KEY]?: string;
    };
    enrichedRequest[REQUEST_USER_KEY] = user;
    if (typeof payload.sid === 'string' && payload.sid.length > 0) {
      enrichedRequest[REQUEST_SESSION_ID_KEY] = payload.sid;
    }
    return true;
  }

  private extractBearer(request: FastifyRequest): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
