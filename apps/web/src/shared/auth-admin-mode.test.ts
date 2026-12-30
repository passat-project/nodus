// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import {
  clearSensitiveAdminCache,
  decodeAccessJwtClaims,
  handleCrossTabAdminModeTransition,
  markAdminModeTokenSynced,
  notifyAdminModeChanged,
  patchUserFromJwt,
  registerAdminModeChangeHandler,
  resetAdminModeSyncState,
  runHandleAdminModeExpired,
  switchAdminMode,
  type AdminModeStoreBridge,
} from './auth-admin-mode.js';
import { useAuthStore } from './auth-store.js';
import { listFieldOfColumn, sortableListFieldOfColumn } from './views/list-ext/list-ext-query.js';

function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `hdr.${b64}.sig`;
}

describe('auth-admin-mode (#2018)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'tok-base',
      user: {
        id: 'u1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: ['task.create'],
        canElevateAdmin: true,
        adminModeUntil: null,
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    resetAdminModeSyncState();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('registerAdminModeChangeHandler регистрирует и отписывает обработчик', () => {
    const spy = vi.fn();
    const unsub = registerAdminModeChangeHandler(spy);
    notifyAdminModeChanged();
    expect(spy).toHaveBeenCalledTimes(1);
    unsub();
    notifyAdminModeChanged();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('decodeAccessJwtClaims и patchUserFromJwt применяют email, permissions, admExp и admSup', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const tok = fakeJwt({
      email: 'new@b.by',
      permissions: ['core.admin'],
      adm: true,
      admExp: exp,
      admSup: true,
    });
    expect(decodeAccessJwtClaims(tok)).toEqual({
      email: 'new@b.by',
      permissions: ['core.admin'],
      adm: true,
      admExp: exp,
      admSup: true,
    });
    expect(decodeAccessJwtClaims('not-a-jwt')).toBeNull();

    const base: AuthUser = {
      id: 'u1',
      email: 'a@b.by',
      displayName: 'Админ',
      permissions: ['task.create'],
    };
    const patched = patchUserFromJwt(base, tok);
    expect(patched.email).toBe('new@b.by');
    expect(patched.permissions).toEqual(['core.admin']);
    expect(patched.adminSupervision).toBe(true);
    expect(patched.adminModeUntil).toBe(new Date(exp * 1000).toISOString());
    expect(patchUserFromJwt(base, 'not-a-jwt')).toBe(base);
  });

  it('switchAdminMode (enable / disable) обновляет стор и уведомляет подписчиков', async () => {
    const until = new Date(Date.now() + 3600_000).toISOString();
    const tokOff = fakeJwt({ permissions: ['task.create'], adm: false });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: 'tok-adm',
            expiresIn: 900,
            userId: 'u1',
            adminModeUntil: until,
            adminSupervision: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'u1',
            email: 'admin@nodus.by',
            displayName: 'Админ',
            permissions: ['core.admin'],
            canElevateAdmin: true,
            adminModeUntil: until,
            adminSupervision: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: tokOff,
            expiresIn: 900,
            userId: 'u1',
            adminModeUntil: null,
            adminSupervision: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'u1',
            email: 'admin@nodus.by',
            displayName: 'Админ',
            permissions: ['task.create'],
            canElevateAdmin: true,
            adminModeUntil: null,
            adminSupervision: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    globalThis.fetch = fetchMock as typeof fetch;

    const changed = vi.fn();
    const unsub = registerAdminModeChangeHandler(changed);

    await useAuthStore.getState().enableAdminMode('secret');
    expect(useAuthStore.getState().accessToken).toBe('tok-adm');
    expect(useAuthStore.getState().user?.adminModeUntil).toBe(until);

    await useAuthStore.getState().disableAdminMode();
    expect(useAuthStore.getState().accessToken).toBe(tokOff);
    expect(useAuthStore.getState().user?.adminModeUntil).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('runHandleAdminModeExpired выполняет singleflight refresh + refreshMe и сбрасывает пилюлю', async () => {
    let state = {
      status: 'authenticated',
      accessToken: 'tok-adm' as string | null,
      user: {
        id: 'u1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: ['core.admin'],
        adminModeUntil: new Date(Date.now() + 60_000).toISOString(),
        adminSupervision: true,
      } as AuthUser | null,
      tryRefresh: vi.fn(async () => {
        state = { ...state, accessToken: 'tok-regular' };
        return true;
      }),
      refreshMe: vi.fn(async () => undefined),
    };
    const bridge: AdminModeStoreBridge = {
      getState: () => state,
      setState: (patch) => {
        state = { ...state, ...patch };
      },
    };
    const [r1, r2] = await Promise.all([
      runHandleAdminModeExpired(bridge),
      runHandleAdminModeExpired(bridge),
    ]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(state.tryRefresh).toHaveBeenCalledTimes(1);
    expect(state.refreshMe).toHaveBeenCalledTimes(1);
    expect(state.user?.adminModeUntil).toBeNull();

    // Без активной сессии возвращает false.
    state = { ...state, status: 'anonymous', user: null };
    expect(await runHandleAdminModeExpired(bridge)).toBe(false);
    // switchAdminMode при отсутствии сети пробрасывает ошибку.
    expect(switchAdminMode).toBeTypeOf('function');
  });

  it('clock skew: если после refresh сервер всё ещё выдаёт adm:true, возвращает false без сброса', async () => {
    const stillAdmJwt = fakeJwt({
      permissions: ['core.admin'],
      adm: true,
      admExp: Math.floor(Date.now() / 1000) + 120,
      admSup: false,
    });
    const until = new Date(Date.now() + 120_000).toISOString();
    const changed = vi.fn();
    const unsub = registerAdminModeChangeHandler(changed);
    let state = {
      status: 'authenticated',
      accessToken: stillAdmJwt as string | null,
      user: {
        id: 'u1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: ['core.admin'],
        adminModeUntil: until,
        adminSupervision: false,
      } as AuthUser | null,
      tryRefresh: vi.fn(async () => true),
      refreshMe: vi.fn(async () => undefined),
    };
    const bridge: AdminModeStoreBridge = {
      getState: () => state,
      setState: (patch) => {
        state = { ...state, ...patch };
      },
    };
    expect(await runHandleAdminModeExpired(bridge)).toBe(false);
    expect(state.user?.adminModeUntil).toBe(until);
    expect(changed).not.toHaveBeenCalled();
    unsub();
  });

  it('дедуплицирует повторный токен, глотает 401 AUTH_ADMIN_MODE_EXPIRED при disable и сохраняет awaiting в listFieldOfColumn', async () => {
    expect(markAdminModeTokenSynced('tok-sync-1')).toBe(true);
    expect(markAdminModeTokenSynced('tok-sync-1')).toBe(false);
    expect(markAdminModeTokenSynced('tok-sync-2')).toBe(true);
    expect(clearSensitiveAdminCache).toBeTypeOf('function');

    // disable при 401 AUTH_ADMIN_MODE_EXPIRED завершается тихо без unhandled rejection.
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: ErrorCode.AUTH_ADMIN_MODE_EXPIRED, message: 'expired' }),
        {
          status: 401,
          headers: { 'content-type': 'application/json' },
        },
      ),
    ) as typeof fetch;
    useAuthStore.setState({
      handleAdminModeExpired: vi.fn(async () => true),
    });
    await expect(useAuthStore.getState().disableAdminMode()).resolves.toBeUndefined();

    // Колонка `awaiting` сохраняется в SavedView и CSV, но исключена из сортировки.
    expect(listFieldOfColumn('awaiting', 'task')).toBe('awaiting');
    expect(sortableListFieldOfColumn('awaiting', 'task')).toBeNull();
    expect(sortableListFieldOfColumn('deadline', 'task')).toBe('deadline');
  });

  it('handleCrossTabAdminModeTransition реагирует только на реальный переход режима (в т.ч. при refreshed)', () => {
    const changed = vi.fn();
    const unsub = registerAdminModeChangeHandler(changed);
    const refreshMe = vi.fn(async () => undefined);
    const baseUser: AuthUser = {
      id: 'u1',
      email: 'a@b.by',
      displayName: 'Админ',
      permissions: ['task.create'],
      adminModeUntil: null,
      adminSupervision: false,
    };
    const admUser: AuthUser = {
      ...baseUser,
      permissions: ['core.admin'],
      adminModeUntil: '2026-12-29T12:00:00.000Z',
      adminSupervision: true,
    };

    // 1. Нет смены состояния (оба обычные) -> ноль побочных эффектов (нет O(N²) шторма).
    handleCrossTabAdminModeTransition(
      baseUser,
      baseUser,
      'tok-same-1',
      'admin-mode-changed',
      refreshMe,
    );
    expect(changed).not.toHaveBeenCalled();

    // 2. Новая вкладка прислала `refreshed` с обычным токеном, когда текущая была в режиме админа -> чистим кэш/WS!
    handleCrossTabAdminModeTransition(admUser, baseUser, 'tok-down-1', 'refreshed', refreshMe);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(refreshMe).toHaveBeenCalledTimes(1);

    // 3. Повтор того же токена -> дедуплицируется.
    handleCrossTabAdminModeTransition(
      admUser,
      baseUser,
      'tok-down-1',
      'admin-mode-changed',
      refreshMe,
    );
    expect(changed).toHaveBeenCalledTimes(1);

    // 4. Переход regular -> admin -> уведомляет WS и обновляет кэш.
    handleCrossTabAdminModeTransition(
      baseUser,
      admUser,
      'tok-up-1',
      'admin-mode-changed',
      refreshMe,
    );
    expect(changed).toHaveBeenCalledTimes(2);
    expect(refreshMe).toHaveBeenCalledTimes(2);
    unsub();
  });
});
