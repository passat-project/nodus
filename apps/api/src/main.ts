import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import fastifyRateLimit, { type RateLimitPluginOptions } from '@fastify/rate-limit';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyPluginCallback } from 'fastify';
import type { Redis } from 'ioredis';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { validateEnv } from './core/config/env.schema.js';
import { registerCoreFastifyPlugins } from './core/http/register-fastify-plugins.js';
import { buildRateLimitKey } from './core/http/rate-limit-key.js';
import { registerUnhandledRejectionHandler } from './core/logging/unhandled-rejection.js';
import { registerSlowHttpHook } from './core/observability/slow-http.hook.js';
import { setupOpenApi } from './core/openapi/openapi.setup.js';
import { REDIS_CLIENT } from './core/redis/redis.module.js';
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
  const redis = app.get<Redis>(REDIS_CLIENT);

  // Верификация access-JWT с проверкой стоп-листа уволенных/отозванных сессий (W17-14, W17-15).
  const verifyActiveAccessToken = async (token: string) => {
    const payload = await tokenService.verifyAccessToken(token);
    if (await revokedUsers.isRevoked(payload.sub, payload.iat)) {
      throw new Error('Access token revoked');
    }
    return payload;
  };

  // Сквозные плагины (cookie, multipart вложений #57) — общая точка с
  // интеграционными фикстурами (core/http/register-fastify-plugins).
  await registerCoreFastifyPlugins(app);

  // Лёгкий мониторинг медленных HTTP-запросов (> 300 мс, #1432, zero cloud).
  registerSlowHttpHook(app.getHttpAdapter().getInstance(), {
    onSlowRequest: (payload) => logger.warn(payload, 'Медленный HTTP-запрос', 'SlowHttpHook'),
  });

  // Базовый rate limit (регистрируем ДО setupOpenApi, чтобы покрыть и /api/docs* при включении).
  // Общий Redis-стор сохраняет счётчики между рестартами и репликами (W17-15);
  // skipOnError защищает от 500 при кратковременном моргании Redis. В тестах выключен.
  if (env.NODE_ENV !== 'test') {
    await app.register(fastifyRateLimit as FastifyPluginCallback<RateLimitPluginOptions>, {
      global: true,
      max: env.RATE_LIMIT_MAX,
      timeWindow: '1 minute',
      redis,
      nameSpace: 'nodus:rl:',
      skipOnError: true,
      // Считаем rate-limit по верифицированному не-отозванному userId (кроме /auth/*, где всегда IP, #1431, W17-15).
      keyGenerator: (request) => buildRateLimitKey(request, verifyActiveAccessToken),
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
  // (включается только явным `OPENAPI_ENABLED=true` и требует `Permission.CORE_ADMIN`).
  const openApiEnabled = env.OPENAPI_ENABLED ?? env.NODE_ENV !== 'production';
  if (openApiEnabled) {
    setupOpenApi(app, verifyActiveAccessToken, {
      requireAdmin: env.NODE_ENV === 'production',
    });
  }

  await app.listen(env.API_PORT, '0.0.0.0');
}

void bootstrap();
