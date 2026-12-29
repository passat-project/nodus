// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { api, ApiError } from './api-client.js';
import { useAuthStore } from './auth-store.js';

describe('api-client 401 обработка режима администратора (#2018)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'adm-jwt',
      user: {
        id: 'u1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: ['core.admin'],
        canElevateAdmin: true,
        adminModeUntil: new Date(Date.now() + 60_000).toISOString(),
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('401 AUTH_INVALID_CREDENTIALS НЕ вызывает tryRefresh и НЕ повторяет запрос', async () => {
    const tryRefresh = vi.fn(async () => true);
    useAuthStore.setState({ tryRefresh });

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: ErrorCode.AUTH_INVALID_CREDENTIALS, message: 'Bad password' }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    await expect(
      api('/auth/admin-mode/enable', { method: 'POST', body: { password: 'wrong' } }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS, status: 401 });
    expect(tryRefresh).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('401 AUTH_ADMIN_MODE_EXPIRED вызывает handleAdminModeExpired: повторяет GET, но НЕ повторяет POST', async () => {
    const handleAdminModeExpired = vi.fn(async () => {
      useAuthStore.setState({ accessToken: 'regular-jwt' });
      return true;
    });
    useAuthStore.setState({ handleAdminModeExpired });

    // GET → мягкий повтор с обычным токеном.
    const getFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ code: ErrorCode.AUTH_ADMIN_MODE_EXPIRED, message: 'Expired' }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    globalThis.fetch = getFetch as typeof fetch;

    await expect(api<{ ok: boolean }>('/tasks')).resolves.toEqual({ ok: true });
    expect(handleAdminModeExpired).toHaveBeenCalledTimes(1);
    expect(getFetch).toHaveBeenCalledTimes(2);

    // POST → handleAdminModeExpired вызывается, но мутация НЕ повторяется молча.
    const postFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: ErrorCode.AUTH_ADMIN_MODE_EXPIRED, message: 'Expired' }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
    );
    globalThis.fetch = postFetch as typeof fetch;

    let caught: unknown;
    try {
      await api('/directory/roles', { method: 'POST', body: { name: 'X' } });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe(ErrorCode.AUTH_ADMIN_MODE_EXPIRED);
    expect(handleAdminModeExpired).toHaveBeenCalledTimes(2);
    expect(postFetch).toHaveBeenCalledTimes(1);
  });
});
