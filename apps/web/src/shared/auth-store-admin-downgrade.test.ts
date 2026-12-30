// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

const toastInfo = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({
  toast: { info: toastInfo, success: vi.fn(), error: vi.fn() },
}));

import { registerAdminModeChangeHandler, resetAdminModeSyncState } from './auth-admin-mode.js';
import { useAuthStore } from './auth-store.js';
import { queryClient } from './lib/query-client.js';

function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`;
}

describe('useAuthStore.tryRefresh — сброс режима администратора при смене пароля (#2060)', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    toastInfo.mockReset();
    resetAdminModeSyncState();
    queryClient.clear();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    queryClient.clear();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('tryRefresh({ suppressAdminModeToast: true }) чистит админский кэш, переподключает WS и обновляет /auth/me без лишнего тоста', async () => {
    const admToken = fakeJwt({
      permissions: ['core.admin'],
      adm: true,
      admExp: Math.floor(Date.now() / 1000) + 3600,
      admSup: true,
    });
    const plainToken = fakeJwt({
      permissions: ['task.create'],
      adm: false,
    });
    const user: AuthUser = {
      id: '00000000-0000-4000-8000-000000000099',
      email: 'admin@nodus.local',
      displayName: 'Администратор',
      permissions: ['core.admin'],
      adminModeUntil: '2026-12-30T21:00:00.000Z',
      adminSupervision: true,
    };

    const wsNotified = vi.fn();
    const unsub = registerAdminModeChangeHandler(wsNotified);
    const refreshMe = vi.fn().mockResolvedValue(undefined);

    // Кладём секретный проект в неактивный кэш TanStack Query (gcTime 30 мин).
    const secretKey = ['projects', 'detail', 'secret-1'];
    queryClient.setQueryData(secretKey, { id: 'secret-1', visibility: 'secret' });

    useAuthStore.setState({
      status: 'authenticated',
      accessToken: admToken,
      user,
      refreshMe,
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ accessToken: plainToken, expiresIn: 900, userId: user.id }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as typeof fetch;

    const ok = await useAuthStore.getState().tryRefresh({ suppressAdminModeToast: true });

    expect(ok).toBe(true);
    expect(useAuthStore.getState().user?.adminModeUntil).toBeNull();
    expect(useAuthStore.getState().user?.adminSupervision).toBe(false);
    // Секретный кэш очищен, WS-реконнект и refreshMe вызваны, дублирующий тост подавлен.
    expect(queryClient.getQueryData(secretKey)).toBeUndefined();
    expect(wsNotified).toHaveBeenCalledTimes(1);
    expect(refreshMe).toHaveBeenCalledTimes(1);
    expect(toastInfo).not.toHaveBeenCalled();

    unsub();
  });
});
