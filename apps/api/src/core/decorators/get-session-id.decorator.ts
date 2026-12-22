import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/** Ключ верифицированного `sid` из access-JWT в объекте запроса Fastify. */
export const REQUEST_SESSION_ID_KEY = 'authSessionId';

/**
 * Доступ к идентификатору текущей сессии пользователя (`sid` из access-JWT)
 * без импорта модуля `auth` (соблюдение границ I3/I6).
 */
export const GetSessionId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    return (request as FastifyRequest & { [REQUEST_SESSION_ID_KEY]?: string })[
      REQUEST_SESSION_ID_KEY
    ];
  },
);
