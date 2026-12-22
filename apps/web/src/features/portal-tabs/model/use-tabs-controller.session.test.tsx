// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../../../shared/auth-store.js';
import { portalTabsStorageKey, usePortalTabsStore } from './tabs-store.js';
import { useTabsController } from './use-tabs-controller.js';

const h = vi.hoisted(() => {
  const navigate = vi.fn(async () => undefined);
  const router = {
    state: { location: { pathname: '/tasks', searchStr: '?view=kanban' } },
    navigate,
    getMatchedRoutes: vi.fn((pathname: string) => {
      if (pathname === '/login') {
        return [[{ id: '__root__' }, { id: '/login' }], {}, { id: '/login' }];
      }
      return [
        [{ id: '__root__' }, { id: '/shell' }, { id: `/shell${pathname}` }],
        {},
        { id: `/shell${pathname}` },
      ];
    }),
    subscribe: () => () => undefined,
  };
  return { navigate, router };
});

vi.mock('@tanstack/react-router', () => ({ useRouter: () => h.router }));

const tabUrls = () => usePortalTabsStore.getState().tabs.map((t) => t.url);

const saveTabs = (uid: string, id: string, url: string) =>
  window.localStorage.setItem(
    portalTabsStorageKey(uid),
    JSON.stringify({ state: { tabs: [{ id, url, pinned: false }], activeId: id }, version: 1 }),
  );

const loginAs = (id: string) =>
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: `tok-${id}`,
    user: { id, email: `${id}@n.by`, displayName: id, permissions: [] },
  });

beforeEach(() => {
  (window as { nodusDesktop?: object }).nodusDesktop = {};
  h.router.state.location = { pathname: '/tasks', searchStr: '?view=kanban' };
  h.navigate.mockClear();
  window.localStorage.clear();
  useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  usePortalTabsStore.setState({ tabs: [], activeId: null, histories: {}, navSeq: 0 });
});

afterEach(() => {
  cleanup();
  delete (window as { nodusDesktop?: object }).nodusDesktop;
  window.localStorage.clear();
  useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
});

describe('useTabsController: смена и выход пользователя (W14-19)', () => {
  it('при смене userId перечитывает вкладки нового пользователя до sanitizeTabs/seedFromLocation', () => {
    saveTabs('user-a', 'a1', '/letters');
    saveTabs('user-b', 'b1', '/crm');

    loginAs('user-a');
    const { rerender } = renderHook(() => useTabsController());
    expect(tabUrls()).toEqual(['/letters']);
    expect(h.navigate).toHaveBeenCalledWith({ href: '/letters', replace: true });

    h.navigate.mockClear();
    loginAs('user-b');
    rerender();
    expect(tabUrls()).toEqual(['/crm']);
    expect(h.navigate).toHaveBeenCalledWith({ href: '/crm', replace: true });
  });

  it('при выходе (userA -> null) очищает вкладки и НЕ засевает приватный URL текущего роута', () => {
    saveTabs('user-a', 'a1', '/letters/secret-1');
    loginAs('user-a');
    const { rerender } = renderHook(() => useTabsController());
    expect(tabUrls()).toEqual(['/letters/secret-1']);

    h.navigate.mockClear();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
    rerender();

    expect(usePortalTabsStore.getState().tabs).toEqual([]);
    expect(usePortalTabsStore.getState().activeId).toBeNull();
    expect(h.navigate).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(portalTabsStorageKey('user-a'))).toContain(
      '/letters/secret-1',
    );
  });

  it('при прямой смене (userA -> userB) без вкладок у userB засевает /home и уводит роутер с приватного URL', () => {
    saveTabs('user-a', 'a1', '/tasks?view=kanban');
    loginAs('user-a');
    const { rerender } = renderHook(() => useTabsController());

    h.navigate.mockClear();
    loginAs('user-b');
    rerender();

    expect(tabUrls()).toEqual(['/home']);
    expect(h.navigate).toHaveBeenCalledWith({ href: '/home', replace: true });
  });
});
