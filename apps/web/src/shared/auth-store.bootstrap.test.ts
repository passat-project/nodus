import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  unsubscribeLocalWebPush: vi.fn(),
  disableWebPush: vi.fn(async () => undefined),
}));

vi.mock('./lib/web-push.js', () => ({
  unsubscribeLocalWebPush: h.unsubscribeLocalWebPush,
  disableWebPush: h.disableWebPush,
}));

import { useAuthStore } from './auth-store.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('useAuthStore.bootstrap: Web Push при 401 на /auth/me (W14-13)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ status: 'unknown', accessToken: null, user: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('снимает локальную Web Push подписку, если /auth/refresh успешен, а /auth/me вернул 401', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, {
          accessToken: 'access-1',
          userId: '11111111-1111-4111-8111-111111111111',
        });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(401, { code: 'UNAUTHENTICATED', message: 'Сессия недействительна' });
      }
      return jsonResponse(500, {});
    });
    vi.stubGlobal('fetch', fetchMock);

    await useAuthStore.getState().bootstrap();

    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(h.unsubscribeLocalWebPush).toHaveBeenCalledTimes(1);
  });
});
