// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../../../shared/auth-store.js';
import { usePortalTabsStore } from './tabs-store.js';
import { isValidShellTabUrl, useTabsController } from './use-tabs-controller.js';

/**
 * Контроллер вкладок (#1038, #1992): старт сессии (seed/restore), санация
 * устаревших маршрутов через `routeMatcher` и синхронизация `window.location`.
 */
const h = vi.hoisted(() => {
  const router = {
    state: { location: { pathname: '/tasks', searchStr: '?view=kanban' } },
    getMatchedRoutes: vi.fn(
      (
        pathname: string,
      ): [Array<{ id: string }>, Record<string, string>, { id: string } | undefined] => {
        const dead = pathname.startsWith('/employees') || pathname.startsWith('/kb');
        if (dead) return [[{ id: '__root__' }], {}, undefined];
        if (pathname === '/login') {
          return [[{ id: '__root__' }, { id: '/login' }], {}, { id: '/login' }];
        }
        return [
          [{ id: '__root__' }, { id: '/shell' }, { id: `/shell${pathname}` }],
          {},
          { id: `/shell${pathname}` },
        ];
      },
    ),
  };
  return { router };
});

vi.mock('@tanstack/react-router', () => ({ useRouter: () => h.router }));

function setStateShell(on: boolean): void {
  if (on) (window as { nodusDesktop?: object }).nodusDesktop = {};
  else delete (window as { nodusDesktop?: object }).nodusDesktop;
}

function resetStore(): void {
  usePortalTabsStore.setState({
    tabs: [],
    activeId: null,
    histories: {},
    mountedIds: [],
    lastActiveAt: {},
    reloadNonce: {},
  });
}

function setTabs(
  entries: ReadonlyArray<[string, string]>,
  activeId: string | null,
  histories: Record<string, { entries: string[]; index: number }> = {},
): void {
  usePortalTabsStore.setState({
    tabs: entries.map(([id, url]) => ({ id, url, pinned: false })),
    activeId,
    histories,
    mountedIds: activeId ? [activeId] : [],
  });
}

const tabUrls = () => usePortalTabsStore.getState().tabs.map((t) => t.url);

beforeEach(() => {
  useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  window.localStorage.clear();
  window.history.replaceState(null, '', '/tasks?view=kanban');
  resetStore();
  setStateShell(true);
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  setStateShell(false);
  resetStore();
  window.localStorage.clear();
});

describe('useTabsController: старт сессии (#1038, #1992)', () => {
  it('первый запуск — seeding текущим адресом, монтируется только активная вкладка', () => {
    renderHook(() => useTabsController());
    const state = usePortalTabsStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBe('/tasks?view=kanban');
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.mountedIds).toEqual([state.activeId]);
  });

  it('персист вернул вкладки — restore синхронизирует window.location с активной вкладкой', () => {
    setTabs(
      [
        ['t1', '/letters?tab=incoming'],
        ['t2', '/home'],
      ],
      't1',
    );
    renderHook(() => useTabsController());
    expect(usePortalTabsStore.getState().tabs).toHaveLength(2);
    expect(window.location.pathname + window.location.search).toBe('/letters?tab=incoming');
  });

  it('в браузере (не оболочка) контроллер ничего не делает', () => {
    setStateShell(false);
    renderHook(() => useTabsController());
    expect(usePortalTabsStore.getState().tabs).toHaveLength(0);
  });
});

describe('useTabsController: защита от удалённых маршрутов (#1290)', () => {
  it('isValidShellTabUrl отклоняет внешние ссылки, пустые пути, 404 и вне-shell маршруты', () => {
    expect(isValidShellTabUrl(h.router, '/tasks?view=kanban')).toBe(true);
    expect(isValidShellTabUrl(h.router, '/employees')).toBe(false);
    expect(isValidShellTabUrl(h.router, '/kb/pages/1')).toBe(false);
    expect(isValidShellTabUrl(h.router, '/login')).toBe(false);
    expect(isValidShellTabUrl(h.router, 'https://evil.example')).toBe(false);
    expect(isValidShellTabUrl(h.router, '')).toBe(false);
  });

  it('старт сессии с сохранённой единственной вкладкой /employees санирует на текущий адрес', () => {
    setTabs([['old', '/employees']], 'old');
    renderHook(() => useTabsController());
    const state = usePortalTabsStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBe('/tasks?view=kanban');
  });

  it('старт сессии с активной /employees и живой /home удаляет мёртвую и активирует /home', () => {
    setTabs(
      [
        ['t1', '/home'],
        ['t2', '/employees?view=structure'],
      ],
      't2',
    );
    renderHook(() => useTabsController());
    const state = usePortalTabsStore.getState();
    expect(tabUrls()).toEqual(['/home']);
    expect(state.activeId).toBe('t1');
    expect(window.location.pathname).toBe('/home');
  });
});
