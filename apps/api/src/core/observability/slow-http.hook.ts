import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { performance } from 'node:perf_hooks';

import { maskTokenPath } from '../logging/mask-token-path.js';

/** Порог логирования медленного HTTP-запроса по умолчанию (мс, #1432). */
export const DEFAULT_SLOW_HTTP_THRESHOLD_MS = 300;

/** Символ для хранения времени старта запроса на экземпляре FastifyRequest. */
const REQ_START_SYMBOL = Symbol('nodus.reqStartMs');

type TimedFastifyRequest = FastifyRequest & {
  [REQ_START_SYMBOL]?: number;
};

/** Полезная нагрузка структурированного лога медленного HTTP-запроса. */
export interface SlowHttpLogPayload {
  event: 'slow_http_request';
  method: string;
  route: string;
  statusCode: number;
  durationMs: number;
  traceId: string;
}

/** Параметры регистрации Fastify-хука логирования медленных HTTP-запросов. */
export interface SlowHttpHookOptions {
  /** Порог длительности запроса (мс), начиная с которого пишется warning. */
  thresholdMs?: number;
  /** Колбэк логирования предупреждения (в проде — Pino `logger.warn`). */
  onSlowRequest: (payload: SlowHttpLogPayload) => void;
}

/**
 * Пути, исключённые из предупреждений о медленных запросах:
 * - `/api/v1/health*` — системные проверки;
 * - SSE-поток ассистента `/stream` — намеренно долгоживущее соединение.
 */
function isIgnoredPath(path: string): boolean {
  return path.startsWith('/api/v1/health') || path.endsWith('/stream');
}

/**
 * Безопасно нормализует путь для лога: предпочитает параметризованный шаблон
 * маршрута Fastify (`routeOptions.url`), а при его отсутствии отрезает query string
 * и маскирует одноразовые токены, чтобы в логах не оседали поисковые запросы и PII.
 */
export function resolveSafeLogRoute(request: FastifyRequest): string {
  const matched = request.routeOptions?.url;
  if (matched) return matched;
  const rawUrl = request.url ?? '';
  const withoutQuery = rawUrl.includes('?') ? rawUrl.slice(0, rawUrl.indexOf('?')) : rawUrl;
  return maskTokenPath(withoutQuery);
}

/**
 * Регистрирует лёгкие Fastify-хуки `onRequest` / `onResponse` для выявления
 * медленных HTTP-запросов (> 300 мс) без внешних APM-агентов (#1432, I11).
 */
export function registerSlowHttpHook(fastify: FastifyInstance, options: SlowHttpHookOptions): void {
  const thresholdMs = options.thresholdMs ?? DEFAULT_SLOW_HTTP_THRESHOLD_MS;

  fastify.addHook('onRequest', (request: TimedFastifyRequest, _reply: FastifyReply, done) => {
    request[REQ_START_SYMBOL] = performance.now();
    done();
  });

  fastify.addHook('onResponse', (request: TimedFastifyRequest, reply: FastifyReply, done) => {
    const startMs = request[REQ_START_SYMBOL];
    if (startMs !== undefined) {
      const durationMs = Math.round((performance.now() - startMs) * 10) / 10;
      if (durationMs >= thresholdMs) {
        const route = resolveSafeLogRoute(request);
        if (!isIgnoredPath(route)) {
          options.onSlowRequest({
            event: 'slow_http_request',
            method: request.method,
            route,
            statusCode: reply.statusCode,
            durationMs,
            traceId: String(request.id),
          });
        }
      }
    }
    done();
  });
}
