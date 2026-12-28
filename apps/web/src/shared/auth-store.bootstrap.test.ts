import { QueryObserver } from '@tanstack/react-query';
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
import { queryClient } from './lib/query-client.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('useAuthStore.bootstrap: Web Push при 401 на /auth/me (W14-13)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
    useAuthStore.setState({ status: 'unknown', accessToken: null, user: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    queryClient.clear();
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
    queryClient.setQueryData(['public', 'page'], { ok: true });

    await useAuthStore.getState().bootstrap();

    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(h.unsubscribeLocalWebPush).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(['public', 'page'])).toEqual({ ok: true });
  });

  it('анонимный bootstrap (401 на /auth/refresh) не вешает активный запрос страницы сброса (#1789)', async () => {
    let releaseInfo!: (response: Response) => void;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        return Promise.resolve(
          jsonResponse(401, { code: 'AUTH_SESSION_INVALID', message: 'Сессия недействительна' }),
        );
      }
      if (url.includes('/password-resets/')) {
        return new Promise<Response>((resolve) => {
          releaseInfo = resolve;
        });
      }
      return Promise.resolve(jsonResponse(500, {}));
    });
    vi.stubGlobal('fetch', fetchMock);

    const info = {
      kind: 'reset',
      displayName: 'Новиков Иван',
      email: 'new@nodus.by',
      expiresAt: '2099-01-01T00:00:00.000Z',
    };
    const observer = new QueryObserver(queryClient, {
      queryKey: ['invitation', 'reset', 'token-1'],
      queryFn: async () => {
        const response = await fetch('/api/v1/password-resets/token-1');
        return (await response.json()) as typeof info;
      },
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => {});
    expect(observer.getCurrentResult().isLoading).toBe(true);

    await useAuthStore.getState().bootstrap();
    expect(useAuthStore.getState().status).toBe('anonymous');
    releaseInfo(jsonResponse(200, info));

    await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(info));
    expect(observer.getCurrentResult().isLoading).toBe(false);
    unsubscribe();
  });

  it('forceLogout локально сбрасывает сессию, кэш и Web Push без запроса к API', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'access-1',
      user: { id: '11111111-1111-4111-8111-111111111111' } as never,
    });
    queryClient.setQueryData(['private'], { secret: 1 });

    useAuthStore.getState().forceLogout();

    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(queryClient.getQueryData(['private'])).toBeUndefined();
    expect(h.unsubscribeLocalWebPush).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
