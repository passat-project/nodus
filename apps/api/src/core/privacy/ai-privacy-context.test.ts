import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AI_PRIVACY_INJECT_HEADER, AiPrivacyContext } from './ai-privacy-context.js';

/** Тесты AsyncLocalStorage-контекста приватности и одноразовых токенов `fastify.inject` (#2038). */
describe('AiPrivacyContext', () => {
  it('по умолчанию возвращает false и изолирует состояние по асинхронным веткам', async () => {
    expect(AiPrivacyContext.shouldExcludeConfidential()).toBe(false);

    const [cloud, local] = await Promise.all([
      AiPrivacyContext.run(true, async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return AiPrivacyContext.shouldExcludeConfidential();
      }),
      AiPrivacyContext.run(false, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return AiPrivacyContext.shouldExcludeConfidential();
      }),
    ]);

    expect(cloud).toBe(true);
    expect(local).toBe(false);
    expect(AiPrivacyContext.shouldExcludeConfidential()).toBe(false);
  });

  it('восстанавливает политику приватности через onRequest-токен и отклоняет поддельные заголовки (#2038)', async () => {
    const fastify = Fastify();
    fastify.addHook('onRequest', (request, _reply, done) => {
      const rawToken = request.headers[AI_PRIVACY_INJECT_HEADER];
      delete request.headers[AI_PRIVACY_INJECT_HEADER];
      const excludeConfidential = AiPrivacyContext.consumeInjectToken(rawToken);
      if (excludeConfidential !== undefined) {
        AiPrivacyContext.run(excludeConfidential, () => done());
        return;
      }
      done();
    });
    fastify.get('/api/v1/probe', async (request) => ({
      excludeConfidential: AiPrivacyContext.shouldExcludeConfidential(),
      headerLeak: request.headers[AI_PRIVACY_INJECT_HEADER] ?? null,
    }));
    await fastify.ready();

    try {
      const token = AiPrivacyContext.issueInjectToken(true);
      const valid = await fastify.inject({
        method: 'GET',
        url: '/api/v1/probe',
        headers: { [AI_PRIVACY_INJECT_HEADER]: token },
      });
      expect(JSON.parse(valid.body)).toEqual({
        excludeConfidential: true,
        headerLeak: null,
      });

      // Повторное использование уже потреблённого токена не срабатывает.
      const replay = await fastify.inject({
        method: 'GET',
        url: '/api/v1/probe',
        headers: { [AI_PRIVACY_INJECT_HEADER]: token },
      });
      expect(JSON.parse(replay.body)).toEqual({
        excludeConfidential: false,
        headerLeak: null,
      });

      // Поддельный внешний заголовок игнорируется и удаляется.
      const spoofed = await fastify.inject({
        method: 'GET',
        url: '/api/v1/probe',
        headers: { [AI_PRIVACY_INJECT_HEADER]: 'forged-token' },
      });
      expect(JSON.parse(spoofed.body)).toEqual({
        excludeConfidential: false,
        headerLeak: null,
      });

      // Отзыв токена без запроса не оставляет утечки.
      const revoked = AiPrivacyContext.issueInjectToken(true);
      AiPrivacyContext.revokeInjectToken(revoked);
      expect(AiPrivacyContext.consumeInjectToken(revoked)).toBeUndefined();
    } finally {
      await fastify.close();
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('отклоняет просроченный одноразовый токен после истечения TTL (#2038)', () => {
    vi.useFakeTimers();
    const token = AiPrivacyContext.issueInjectToken(true);
    vi.advanceTimersByTime(61_000);
    expect(AiPrivacyContext.consumeInjectToken(token)).toBeUndefined();
  });
});
