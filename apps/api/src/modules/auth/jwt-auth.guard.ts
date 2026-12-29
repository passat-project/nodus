import { type CanActivate, type ExecutionContext, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { AuthUser } from '@nodus/contracts';

import { REQUEST_SESSION_ID_KEY } from '../../core/decorators/get-session-id.decorator.js';
import { REQUEST_USER_KEY } from '../../core/decorators/get-user.decorator.js';

export { REQUEST_SESSION_ID_KEY };
import { IS_PUBLIC_KEY } from '../../core/decorators/public.decorator.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { RequestSecurityContext } from '../../core/http/request-security-context.js';
import {
  REQUEST_VERIFIED_TOKEN_KEY,
  type RequestVerifiedTokenCache,
} from '../../core/http/verified-token-cache.js';
import { AdminModeService } from './admin-mode.service.js';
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
    @Optional() private readonly adminMode?: AdminModeService,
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

    // Проверка 5 условий активного `adm`-токена на КАЖДОМ запросе (#2018),
    // даже если подпись и базовый стоп-лист были взяты из кэша `REQUEST_VERIFIED_TOKEN_KEY`.
    if (payload.adm === true && this.adminMode) {
      await this.adminMode.verifyActiveAdminToken(
        payload,
        request.ip,
        request.headers['user-agent'] ?? null,
      );
    }

    // Заполняем слот `RequestSecurityContext`, созданный через `als.run` в `registerCoreFastifyPlugins`.
    RequestSecurityContext.populate({
      userId: payload.sub,
      sessionId: typeof payload.sid === 'string' && payload.sid.length > 0 ? payload.sid : null,
      adminMode: payload.adm === true,
      supervision: payload.adm === true && payload.admSup === true,
      adminModeUntil:
        payload.adm === true && typeof payload.admExp === 'number'
          ? new Date(payload.admExp * 1000)
          : null,
    });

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
