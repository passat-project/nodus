import type { FastifyRequest } from 'fastify';
import { ErrorCode, Permission } from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';

/** Верифицированный payload access-токена для проверки доступа к `/api/docs*`. */
export interface DocsAuthPayload {
  sub: string;
  iat?: number;
  permissions?: readonly string[];
}

/** Верификация access-токена с проверкой стоп-листа `RevokedUsersStore` и режима админа (#2018, W17-14). */
export type VerifyAccessToken = (
  token: string,
  request?: FastifyRequest,
) => Promise<DocsAuthPayload | unknown>;

/** Все варианты публикации спеки и UI: /api/docs, /api/docs-json, /api/docs-yaml, ассеты. */
export const DOCS_URL_PREFIX = '/api/docs';

/** Опции нативного Fastify `onRequest`-хука защиты `/api/docs*` (W17-14). */
export interface DocsAuthHookOptions {
  /** Требовать право `Permission.CORE_ADMIN` (включается в `NODE_ENV=production`). */
  requireAdmin?: boolean;
}

/**
 * Декодирует percent-encoding посегментно: один битый `%GG` в соседнем сегменте
 * не срывает декодирование остальных сегментов пути (защита от обходов фильтров).
 */
export function decodePathSegments(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join('/');
}

/**
 * Извлекает и нормализует путь URL синхронно с роутером Fastify (`find-my-way`, W17-14):
 * - извлекает `pathname` из absolute-form (`GET http://host/api/docs-json`);
 * - отрезает `?query` и `#fragment` ДО percent-декодирования (как `find-my-way`,
 *   иначе `/api/%64ocs-json#%` падал бы в `URIError` и обходил проверку);
 * - декодирует `%xx` посегментно один раз и сжимает повторяющиеся слэши.
 */
export function normalizeRequestPath(url: string | undefined): string {
  if (!url) return '';
  let raw = url.trim();
  if (/^https?:\/\//i.test(raw)) {
    try {
      raw = new URL(raw).pathname;
    } catch {
      // невалидный absolute URL — отсекаем только query/fragment ниже
    }
  }
  const withoutQueryOrHash = raw.split(/[?#]/, 1)[0] ?? '';
  return decodePathSegments(withoutQueryOrHash).replace(/\/+/g, '/');
}

/** Проверяет, относится ли запрос к маршрутам OpenAPI (`/api/docs*`). */
export function isDocsRequest(
  request: Pick<FastifyRequest, 'url'> & { routeOptions?: { url?: string } },
): boolean {
  const routeUrl = request.routeOptions?.url;
  if (typeof routeUrl === 'string' && routeUrl.startsWith(DOCS_URL_PREFIX)) {
    return true;
  }
  const normalized = normalizeRequestPath(request.url);
  return normalized.startsWith(DOCS_URL_PREFIX);
}

/**
 * Нативный Fastify `onRequest`-хук защиты маршрутов `/api/docs*` (W17-14, #19, I2).
 *
 * Заменяет raw `@fastify/middie`-посредник, чтобы использовать `request.routeOptions.url`
 * и общую нормализацию пути без рассинхрона с `find-my-way`, проверять стоп-лист
 * отозванных токенов (`RevokedUsersStore`) и требовать `Permission.CORE_ADMIN` в production.
 */
export interface DocsAuthReply {
  code(statusCode: number): DocsAuthReply;
  send(payload: unknown): unknown;
}

export function createDocsAuthHook(
  verifyAccessToken: VerifyAccessToken,
  options: DocsAuthHookOptions = {},
) {
  return async (
    request: Pick<FastifyRequest, 'url' | 'headers' | 'id'> & { routeOptions?: { url?: string } },
    reply: DocsAuthReply,
  ): Promise<void> => {
    if (!isDocsRequest(request)) {
      return;
    }

    const authHeader = request.headers.authorization;
    const [scheme, token] = typeof authHeader === 'string' ? authHeader.split(' ') : [];
    if (scheme !== 'Bearer' || !token) {
      await reply.code(401).send({
        code: ErrorCode.UNAUTHENTICATED,
        message: 'Authentication required',
        traceId: String(request.id),
      });
      return;
    }

    let payload: DocsAuthPayload | unknown;
    try {
      payload = await verifyAccessToken(token, request as FastifyRequest);
    } catch (error) {
      if (error instanceof DomainException && error.code === ErrorCode.AUTH_ADMIN_MODE_EXPIRED) {
        await reply.code(401).send({
          code: ErrorCode.AUTH_ADMIN_MODE_EXPIRED,
          message: 'Admin mode expired or revoked',
          traceId: String(request.id),
        });
        return;
      }
      await reply.code(401).send({
        code: ErrorCode.UNAUTHENTICATED,
        message: 'Access token expired or invalid',
        traceId: String(request.id),
      });
      return;
    }

    if (options.requireAdmin) {
      const perms = (payload as DocsAuthPayload | null | undefined)?.permissions;
      if (!Array.isArray(perms) || !perms.includes(Permission.CORE_ADMIN)) {
        await reply.code(403).send({
          code: ErrorCode.FORBIDDEN,
          message: 'Administrator permission required for OpenAPI docs',
          traceId: String(request.id),
        });
        return;
      }
    }
  };
}
