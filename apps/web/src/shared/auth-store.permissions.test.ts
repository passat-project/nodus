import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { extractJwtPermissions, useAuthStore } from './auth-store.js';

/**
 * Тесты немедленного обновления прав в `useAuthStore` (#1639):
 * при ротации access-токена (`tryRefresh`) права в UI обновляются сразу из
 * payload свежего JWT без F5 и без лишних сетевых запросов.
 */

/** Кодирует UTF-8 JSON в base64url JWT (поддерживает кириллицу в displayName). */
function makeJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) => {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  };
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'old-token',
    user: {
      id: 'user-1',
      email: 'u@nodus.by',
      displayName: 'Иванов Иван',
      permissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE, Permission.DIRECTORY_MANAGE],
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  useAuthStore.setState({ status: 'unknown', accessToken: null, user: null });
});

describe('useAuthStore: синхронизация прав при tryRefresh / refreshMe (#1639)', () => {
  it('extractJwtPermissions читает массив permissions из валидного JWT и возвращает null для мусора', () => {
    const token = makeJwt({ sub: 'u1', permissions: [Permission.DIRECTORY_READ] });
    expect(extractJwtPermissions(token)).toEqual([Permission.DIRECTORY_READ]);
    expect(extractJwtPermissions('opaque-token')).toBeNull();
    expect(extractJwtPermissions('a.!!!.c')).toBeNull();
  });

  it('tryRefresh мгновенно снимает админские права из user.permissions по payload нового JWT', async () => {
    const downgradedJwt = makeJwt({
      sub: 'user-1',
      permissions: [Permission.DIRECTORY_READ],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, { accessToken: downgradedJwt, expiresIn: 900, userId: 'user-1' }),
      ),
    );

    await expect(useAuthStore.getState().tryRefresh()).resolves.toBe(true);
    expect(useAuthStore.getState().accessToken).toBe(downgradedJwt);
    expect(useAuthStore.getState().user?.permissions).toEqual([Permission.DIRECTORY_READ]);
  });

  it('refreshMe обновляет полную карточку user через GET /auth/me', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          id: 'user-1',
          email: 'u@nodus.by',
          displayName: 'Иванов Иван',
          permissions: [Permission.DIRECTORY_READ],
          modules: ['chat'],
        }),
      ),
    );

    await useAuthStore.getState().refreshMe();
    expect(useAuthStore.getState().user?.permissions).toEqual([Permission.DIRECTORY_READ]);
    expect(useAuthStore.getState().user?.modules).toEqual(['chat']);
  });

  it('extractJwtPermissions корректно читает UTF-8 payload с кириллицей', () => {
    const token = makeJwt({
      sub: 'user-1',
      displayName: 'Иванов Иван Иванович',
      permissions: [Permission.DIRECTORY_READ, Permission.TASK_CREATE],
    });
    expect(extractJwtPermissions(token)).toEqual([
      Permission.DIRECTORY_READ,
      Permission.TASK_CREATE,
    ]);
  });

  it('refreshMe не перезаписывает свежие права устаревшим ответом от предыдущего accessToken', async () => {
    let resolveFirst!: (res: Response) => void;
    const firstPromise = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => firstPromise),
    );

    const inflightFirst = useAuthStore.getState().refreshMe();
    // Пока летит первый /auth/me от old-token, tryRefresh уже обновил токен и снял админку.
    useAuthStore.setState({
      accessToken: 'newer-token',
      user: {
        id: 'user-1',
        email: 'u@nodus.by',
        displayName: 'Иванов Иван',
        permissions: [Permission.DIRECTORY_READ],
      },
    });
    resolveFirst(
      jsonResponse(200, {
        id: 'user-1',
        email: 'u@nodus.by',
        displayName: 'Иванов Иван',
        permissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE],
      }),
    );
    await inflightFirst;

    expect(useAuthStore.getState().user?.permissions).toEqual([Permission.DIRECTORY_READ]);
  });
});
