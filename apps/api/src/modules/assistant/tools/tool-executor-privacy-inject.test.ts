import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { registerCoreFastifyPlugins } from '../../../core/http/register-fastify-plugins.js';
import {
  AI_PRIVACY_INJECT_HEADER,
  AiPrivacyContext,
} from '../../../core/privacy/ai-privacy-context.js';
import { ToolExecutorService } from './tool-executor.service.js';

/**
 * Сквозной тест проброса `AiPrivacyContext` из `ToolExecutorService` через настоящий `fastify.inject`
 * и реальный хук `registerCoreFastifyPlugins` (#2038).
 * Проверяет, что ленивый thenable `light-my-request` не обнуляет политику облачной приватности.
 */
describe('ToolExecutorService + реальный fastify.inject (AiPrivacyContext, #2038)', () => {
  it('пробрасывает excludeConfidential=true и false внутрь обработчика маршрута и удаляет внутренний заголовок', async () => {
    const fastify = Fastify();
    const fakeNestApp = {
      getHttpAdapter: () => ({ getInstance: () => fastify }),
      register: fastify.register.bind(fastify),
    };
    await registerCoreFastifyPlugins(fakeNestApp as never);
    fastify.get('/api/v1/privacy-probe', async (request) => ({
      excludeConfidential: AiPrivacyContext.shouldExcludeConfidential(),
      headerLeak: request.headers[AI_PRIVACY_INJECT_HEADER] ?? null,
    }));
    await fastify.ready();

    try {
      const executor = new ToolExecutorService({
        httpAdapter: { getInstance: () => fastify },
      } as never);

      const cloud = await executor.callGet(
        'Bearer token',
        { method: 'GET', path: '/privacy-probe' },
        new AbortController().signal,
        true,
      );
      expect(cloud).toEqual({
        ok: true,
        data: { excludeConfidential: true, headerLeak: null },
      });

      const local = await executor.callGet(
        'Bearer token',
        { method: 'GET', path: '/privacy-probe' },
        new AbortController().signal,
        false,
      );
      expect(local).toEqual({
        ok: true,
        data: { excludeConfidential: false, headerLeak: null },
      });

      // Обычный внешний запрос без токена не должен включать excludeConfidential.
      const plain = await fastify.inject({ method: 'GET', url: '/api/v1/privacy-probe' });
      expect(plain.json()).toEqual({ excludeConfidential: false, headerLeak: null });
    } finally {
      await fastify.close();
    }
  });
});
