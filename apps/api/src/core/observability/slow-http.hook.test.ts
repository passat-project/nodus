import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerSlowHttpHook, resolveSafeLogRoute } from './slow-http.hook.js';

describe('registerSlowHttpHook', () => {
  const instances: ReturnType<typeof Fastify>[] = [];

  afterEach(async () => {
    for (const app of instances) await app.close();
    instances.length = 0;
  });

  it('логирует медленный запрос с параметризованным шаблоном маршрута (без query/PII)', async () => {
    const app = Fastify({ genReqId: () => 'trace-1' });
    instances.push(app);
    const onSlowRequest = vi.fn();

    registerSlowHttpHook(app, { thresholdMs: 25, onSlowRequest });
    app.get('/api/v1/tasks/:id', async () => {
      await new Promise((resolve) => setTimeout(resolve, 45));
      return { ok: true };
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/tasks/550e8400-e29b-41d4-a716-446655440000?search=secret',
    });

    expect(res.statusCode).toBe(200);
    expect(onSlowRequest).toHaveBeenCalledTimes(1);
    expect(onSlowRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'slow_http_request',
        method: 'GET',
        route: '/api/v1/tasks/:id',
        statusCode: 200,
        traceId: 'trace-1',
      }),
    );
  });

  it('не логирует быстрые запросы, /health и /stream', async () => {
    const app = Fastify();
    instances.push(app);
    const onSlowRequest = vi.fn();

    registerSlowHttpHook(app, { thresholdMs: 20, onSlowRequest });
    app.get('/api/v1/fast', async () => ({ ok: true }));
    app.get('/api/v1/health/ready', async () => {
      await new Promise((resolve) => setTimeout(resolve, 35));
      return { status: 'ok' };
    });
    app.get('/api/v1/assistant/runs/:id/stream', async () => {
      await new Promise((resolve) => setTimeout(resolve, 35));
      return { ok: true };
    });

    await app.inject({ method: 'GET', url: '/api/v1/fast' });
    await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
    await app.inject({ method: 'GET', url: '/api/v1/assistant/runs/1/stream' });

    expect(onSlowRequest).not.toHaveBeenCalled();
  });

  it('resolveSafeLogRoute вырезает query string и маскирует токены при отсутствии routeOptions.url', () => {
    const req = {
      url: '/api/v1/invitations/secret-token-123/accept?foo=bar',
      routeOptions: {},
    } as Parameters<typeof resolveSafeLogRoute>[0];
    expect(resolveSafeLogRoute(req)).toBe('/api/v1/invitations/[redacted]/accept');
  });
});
