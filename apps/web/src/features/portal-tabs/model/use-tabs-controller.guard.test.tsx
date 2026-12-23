// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notifyNavigationGuardDecision } from '../../../shared/lib/tab-bridge.js';
import { usePortalTabsStore } from './tabs-store.js';
import { useTabsController } from './use-tabs-controller.js';

/**
 * Связка контроллера вкладок и блокера навигации (#1544): пока
 * `NavigationGuard` спрашивает «Уйти без публикации?», полоса вкладок не
 * должна оставаться на вкладке, переход на которую заблокирован.
 */

const h = vi.hoisted(() => {
  const navigate = vi.fn(async () => undefined);
  const listeners: Record<
    string,
    (event: { toLocation: { pathname: string; searchStr: string } }) => void
  > = {};
  const router = {
    state: { location: { pathname: '/automation', searchStr: '' } },
    navigate,
    getMatchedRoutes: vi.fn(() => [
      [{ id: '__root__' }, { id: '/shell' }, { id: '/shell/automation' }],
      {},
      { id: '/shell/automation' },
    ]),
    subscribe: (
      type: string,
      fn: (event: { toLocation: { pathname: string; searchStr: string } }) => void,
    ) => {
      listeners[type] = fn;
      return () => {
        delete listeners[type];
      };
    },
  };
  return { navigate, listeners, router };
});

vi.mock('@tanstack/react-router', () => ({ useRouter: () => h.router }));

function resolve(pathname: string, searchStr = ''): void {
  h.listeners['onResolved']?.({ toLocation: { pathname, searchStr } });
}

function resetStore(): void {
  usePortalTabsStore.getState().settlePendingNavigation();
  usePortalTabsStore.setState({ tabs: [], activeId: null, histories: {}, navSeq: 0 });
}

beforeEach(() => {
  window.localStorage.clear();
  resetStore();
  h.navigate.mockClear();
  for (const key of Object.keys(h.listeners)) delete h.listeners[key];
  (window as { nodusDesktop?: object }).nodusDesktop = {};
});

afterEach(() => {
  cleanup();
  delete (window as { nodusDesktop?: object }).nodusDesktop;
  resetStore();
  window.localStorage.clear();
});

describe('useTabsController: блокировка ухода из черновика (#1544)', () => {
  it('откатывает полосу при показе/отмене диалога и применяет переход при подтверждении', () => {
    usePortalTabsStore.setState({
      tabs: [
        { id: 't1', url: '/automation', pinned: false },
        { id: 't2', url: '/letters?tab=new', pinned: false },
      ],
      activeId: 't1',
      histories: {
        t1: { entries: ['/automation'], index: 0 },
        t2: { entries: ['/letters?tab=new'], index: 0 },
      },
    });
    renderHook(() => useTabsController());
    h.navigate.mockClear();
    usePortalTabsStore.getState().switchTab('t2');
    expect(h.navigate).toHaveBeenCalledWith({ href: '/letters?tab=new', replace: false });
    expect(usePortalTabsStore.getState().activeId).toBe('t2'); // намерение для контроллера

    // Диалог «Уйти без публикации?»: полоса возвращается на прежнюю вкладку.
    notifyNavigationGuardDecision('blocked');
    expect(usePortalTabsStore.getState().activeId).toBe('t1');
    notifyNavigationGuardDecision('cancel');
    expect(usePortalTabsStore.getState().activeId).toBe('t1');

    // Повторное намерение и подтверждение: вкладка переключается.
    usePortalTabsStore.getState().switchTab('t2');
    expect(h.navigate).toHaveBeenCalledTimes(2);
    notifyNavigationGuardDecision('blocked');
    expect(usePortalTabsStore.getState().activeId).toBe('t1');
    notifyNavigationGuardDecision('proceed');
    expect(usePortalTabsStore.getState().activeId).toBe('t2');
    resolve('/letters', '?tab=new');
    expect(usePortalTabsStore.getState().activeId).toBe('t2');
    expect(usePortalTabsStore.getState().histories['t2']!.entries).toEqual(['/letters?tab=new']);
  });

  it('отмена заблокированного перехода восстанавливает закрытую активную вкладку', () => {
    usePortalTabsStore.setState({
      tabs: [
        { id: 't1', url: '/automation', pinned: false },
        { id: 't2', url: '/letters', pinned: false },
      ],
      activeId: 't2',
      histories: {
        t1: { entries: ['/automation'], index: 0 },
        t2: { entries: ['/letters'], index: 0 },
      },
    });
    renderHook(() => useTabsController());
    usePortalTabsStore.getState().closeTab('t2');
    expect(usePortalTabsStore.getState().activeId).toBe('t1');
    expect(usePortalTabsStore.getState().tabs.map((t) => t.id)).toEqual(['t1']);
    notifyNavigationGuardDecision('blocked');
    notifyNavigationGuardDecision('cancel');
    const state = usePortalTabsStore.getState();
    expect(state.activeId).toBe('t2');
    expect(state.tabs.map((t) => t.id)).toEqual(['t1', 't2']);
  });
});
