import fastifyCookie, { type FastifyCookieOptions } from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import type { FastifyMultipartOptions } from '@fastify/multipart';
import type { FastifyPluginCallback } from 'fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

import { AI_PRIVACY_INJECT_HEADER, AiPrivacyContext } from '../privacy/ai-privacy-context.js';
import { createEmptySecuritySlot, RequestSecurityContext } from './request-security-context.js';

/**
 * Сквозные Fastify-плагины приложения — единая точка для main.ts И
 * интеграционных фикстур (иначе фикстура молча расходится с прод-бутом:
 * #57 — вложения падали 415 без multipart).
 */
export async function registerCoreFastifyPlugins(app: NestFastifyApplication): Promise<void> {
  // Изолированные ALS-слоты на каждый HTTP-запрос через `als.run` (#2018, #2038):
  // - `RequestSecurityContext` хранит режим безопасности и IP клиента;
  // - `AiPrivacyContext` восстанавливается по одноразовому внутреннему токену из
  //   `ToolExecutorService.inject()` (поскольку `light-my-request` лениво запускает
  //   `doInject` вне вызывающего ALS); внешний заголовок всегда удаляется и игнорируется.
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', (request, _reply, done) => {
      const rawPrivacyToken = request.headers[AI_PRIVACY_INJECT_HEADER];
      delete request.headers[AI_PRIVACY_INJECT_HEADER];
      const excludeConfidential = AiPrivacyContext.consumeInjectToken(rawPrivacyToken);
      const runWithSecurity = () =>
        RequestSecurityContext.run(createEmptySecuritySlot(request.ip ?? null), () => done());
      if (excludeConfidential !== undefined) {
        AiPrivacyContext.run(excludeConfidential, runWithSecurity);
        return;
      }
      runWithSecurity();
    });

  // Refresh-токен — в httpOnly-cookie (auth.controller).
  await app.register(fastifyCookie as FastifyPluginCallback<FastifyCookieOptions>);

  // Вложения чата (#57, ADR-0013): multipart-стрим через api в MinIO — без
  // буферизации; fileSize = жёсткий потолок хранилища 200 МБ (чат-лимит
  // 100 МБ проверяет сервис вложений по заявленному size до стрима).
  await app.register(fastifyMultipart as FastifyPluginCallback<FastifyMultipartOptions>, {
    limits: {
      fileSize: 200 * 1024 * 1024,
      files: 1,
      fields: 8,
      parts: 12,
    },
  });
}
