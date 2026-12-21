import { Module } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { LoggerModule as PinoLoggerModule } from 'nestjs-pino';
import { stdSerializers } from 'pino';

import { maskTokenPath } from './mask-token-path.js';

/** Параметры query string с секретами/подписями/поисковыми запросами, которые режем в логах (W17-27). */
const SENSITIVE_QUERY_KEYS = new Set([
  'sig',
  'exp',
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'apikey',
  'api_key',
  'password',
  'code',
  'q',
  'search',
  'query',
]);

/** Маскирует чувствительные query-параметры, сохраняя безопасные диагностические (cursor, limit…). */
function sanitizeQueryString(rawQuery: string): string {
  return rawQuery
    .split('&')
    .map((part) => {
      if (!part) return part;
      const eqIdx = part.indexOf('=');
      const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
      let decodedKey = rawKey;
      try {
        decodedKey = decodeURIComponent(rawKey);
      } catch {
        // Невалидный percent-encoding оставляем как есть для проверки ниже.
      }
      if (SENSITIVE_QUERY_KEYS.has(decodedKey.toLowerCase())) {
        return `${rawKey}=[redacted]`;
      }
      return part;
    })
    .join('&');
}

/**
 * Санитизация `req.url` для access-логов `pino-http` (#952, #101, #1706 W17-27):
 * - для `/api/v1/search*` и `/api/v1/files/*` полностью вырезаем query string
 *   (поисковые запросы и подписанные HMAC-ссылки `?exp=&sig=` не должны попадать в логи);
 * - на остальных маршрутах маскируем чувствительные query-параметры (`sig`, `token`, `q`, `search`…);
 * - одноразовые токены приглашения/сброса в пути маскируются через `maskTokenPath`.
 */
export function requestSerializer(req: IncomingMessage): Record<string, unknown> {
  const serialized: Record<string, unknown> = { ...stdSerializers.req(req) };
  let rawUrl = (req.url ?? '').trim();
  if (/^https?:\/\//i.test(rawUrl)) {
    try {
      const parsed = new URL(rawUrl);
      rawUrl = `${parsed.pathname}${parsed.search}`;
    } catch {
      // невалидный absolute URL — разбираем как относительный ниже
    }
  }
  const hashIdx = rawUrl.indexOf('#');
  const withoutHash = hashIdx === -1 ? rawUrl : rawUrl.slice(0, hashIdx);
  const queryIdx = withoutHash.indexOf('?');
  const rawPath = queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
  const rawQuery = queryIdx === -1 ? null : withoutHash.slice(queryIdx + 1);

  // maskTokenPath декодирует percent-encoding, сжимает // и маскирует одноразовые токены.
  const safePath = maskTokenPath(rawPath);
  const lowerPath = safePath.toLowerCase();
  const stripQueryCompletely =
    lowerPath === '/api/v1/search' ||
    lowerPath.startsWith('/api/v1/search/') ||
    lowerPath.startsWith('/api/v1/files/');

  if (rawQuery === null || stripQueryCompletely) {
    serialized.url = safePath;
  } else {
    serialized.url = `${safePath}?${sanitizeQueryString(rawQuery)}`;
  }
  return serialized;
}

/**
 * Логирование (канон — patterns.md): nestjs-pino, traceId = Fastify request.id.
 * Секреты и чувствительные заголовки вырезаются redact-правилами —
 * в логах не должно быть паролей, токенов и cookie (опыт NormaCore, issue #2).
 */
@Module({
  imports: [
    PinoLoggerModule.forRoot({
      pinoHttp: {
        level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-api-key"]',
            'req.headers["idempotency-key"]',
            'res.headers["set-cookie"]',
          ],
          censor: '[redacted]',
        },
        serializers: { req: requestSerializer },
        // traceId во всех request-логах = Fastify request.id (genReqId в main.ts).
        customProps: (req) => ({ traceId: String(req.id) }),
        // Health-checks из docker ходят каждые 10с — не зашумляем лог.
        autoLogging: {
          ignore: (req) => (req.url ?? '').startsWith('/api/v1/health'),
        },
      },
    }),
  ],
})
export class LoggingModule {}
