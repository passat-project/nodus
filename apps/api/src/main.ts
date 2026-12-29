import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import fastifyRateLimit, { type RateLimitPluginOptions } from '@fastify/rate-limit';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { validateEnv } from './core/config/env.schema.js';
import { registerCoreFastifyPlugins } from './core/http/register-fastify-plugins.js';
import { buildRateLimitKey } from './core/http/rate-limit-key.js';
import { registerUnhandledRejectionHandler } from './core/logging/unhandled-rejection.js';
import { registerSlowHttpHook } from './core/observability/slow-http.hook.js';
import { setupOpenApi } from './core/openapi/openapi.setup.js';
import {
  REQUEST_VERIFIED_TOKEN_KEY,
  type RequestVerifiedTokenCache,
} from './core/http/verified-token-cache.js';
import { REDIS_COMMAND_TIMEOUT_MS } from './core/redis/redis-command.js';
import { duplicateRedisClient } from './core/redis/redis-connection.js';
import { REDIS_CLIENT } from './core/redis/redis.module.js';
import { AdminModeService } from './modules/auth/admin-mode.service.js';
import { RevokedUsersStore } from './modules/auth/revoked-users.store.js';
import { TokenService } from './modules/auth/token.service.js';

async function bootstrap(): Promise<void> {
  // Fail-fast: кривое окружение — понятная ошибка до старта, а не в рантайме.
  const env = validateEnv();
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      // traceId = UUID запроса; trustProxy — реальные IP за nginx/Cloudflare Tunnel (аудит).
      // Не `true`: доверяем только хопам из TRUST_PROXY (дефолт — приватные/
      // локальные адреса), иначе прямой клиент подделывает X-Forwarded-For.
      genReqId: () => randomUUID(),
      trustProxy: env.TRUST_PROXY,
    }),
  );
  app.useLogger(app.get(Logger));
  // Фоновая ошибка не должна завершать процесс api (AUD-018): пишем error
  // и продолжаем; uncaughtException не перехватываем.
  const logger = app.get(Logger);
  registerUnhandledRejectionHandler((message, error) =>
    logger.error(message, error instanceof Error ? error.stack : String(error)),
  );
  app.enableShutdownHooks();
  app.setGlobalPrefix('api/v1');

  const tokenService = app.get(TokenService);
  const revokedUsers = app.get(RevokedUsersStore);
  const adminModeService = app.get(AdminModeService);
  const redis = app.get<Redis>(REDIS_CLIENT);

  // Верификация access-JWT с проверкой стоп-листа уволенных/отозванных сессий (W17-14, W17-15)
  // и мемоизацией результата в пределах одного HTTP-запроса, чтобы rate-limit, docs-auth
  // и JwtAuthGuard не выполняли двойной verify + Redis/PG RTT.
  const verifyActiveAccessToken = async (token: string, request?: FastifyRequest) => {
    const reqWithCache = request as
      (FastifyRequest & { [REQUEST_VERIFIED_TOKEN_KEY]?: RequestVerifiedTokenCache }) | undefined;
    const cached = reqWithCache?.[REQUEST_VERIFIED_TOKEN_KEY];
    if (cached && cached.token === token) {
      if (cached.error) throw cached.error;
      return cached.payload!;
    }
    try {
      const payload = await tokenService.verifyAccessToken(token);
      if (await revokedUsers.isRevoked(payload.sub, payload.iat, payload.sid)) {
        throw new Error('Access token revoked');
      }
      if (reqWithCache) {
        reqWithCache[REQUEST_VERIFIED_TOKEN_KEY] = { token, payload };
      }
      return payload;
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (reqWithCache) {
        reqWithCache[REQUEST_VERIFIED_TOKEN_KEY] = { token, error: err };
      }
      throw err;
    }
  };

  // Сквозные плагины (cookie, multipart вложений #57) — общая точка с
  // интеграционными фикстурами (core/http/register-fastify-plugins).
  await registerCoreFastifyPlugins(app);

  // Лёгкий мониторинг медленных HTTP-запросов (> 300 мс, #1432, zero cloud).
  registerSlowHttpHook(app.getHttpAdapter().getInstance(), {
    onSlowRequest: (payload) => logger.warn(payload, 'Медленный HTTP-запрос', 'SlowHttpHook'),
  });

  // Базовый rate limit (регистрируем ДО setupOpenApi, чтобы покрыть и /api/docs* при включении).
  // Используем отдельный fail-fast Redis-клиент (enableOfflineQueue: false + commandTimeout),
  // чтобы при обрыве Redis срабатывал skipOnError вместо бесконечного зависания в offline-очереди.
  // Healthcheck-маршруты исключены из лимита через allowList. В тестах выключен.
  if (env.NODE_ENV !== 'test') {
    const rateLimitRedis = duplicateRedisClient(redis, 'api:rate-limit', {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    });
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onClose', () => {
        rateLimitRedis.disconnect();
      });
    await app.register(fastifyRateLimit as FastifyPluginCallback<RateLimitPluginOptions>, {
      global: true,
      max: env.RATE_LIMIT_MAX,
      timeWindow: '1 minute',
      redis: rateLimitRedis,
      nameSpace: 'nodus:rl:',
      skipOnError: true,
      allowList: (request) => (request.url ?? '').startsWith('/api/v1/health'),
      // Считаем rate-limit по верифицированному не-отозванному userId (кроме /auth/*, где всегда IP, #1431, W17-15).
      keyGenerator: (request) =>
        buildRateLimitKey(request, (token) => verifyActiveAccessToken(token, request)),
      errorResponseBuilder: (request, context) => ({
        // Обязателен числовой statusCode: DomainExceptionFilter.isFastifyError
        // маппит ошибку в 429 RATE_LIMITED только по нему, без него уходит 500.
        statusCode: context.statusCode,
        code: 'RATE_LIMITED',
        message: `Too many requests, retry after ${context.after}`,
        traceId: String(request.id),
      }),
    });
  }

  // OpenAPI из кода (I2, issue #19, W17-14): в production отключён по умолчанию
  // (включается только явным `OPENAPI_ENABLED=true` и требует активный режим администратора).
  const openApiEnabled = env.OPENAPI_ENABLED ?? env.NODE_ENV !== 'production';
  if (openApiEnabled) {
    setupOpenApi(
      app,
      async (token, request) => {
        const payload = await verifyActiveAccessToken(token, request);
        if (payload.adm === true && request) {
          await adminModeService.verifyActiveAdminToken(
            payload,
            request.ip,
            request.headers['user-agent'] ?? null,
          );
        }
        return payload;
      },
      {
        requireAdmin: env.NODE_ENV === 'production',
      },
    );
  }

  await app.listen(env.API_PORT, '0.0.0.0');
}

void bootstrap();
