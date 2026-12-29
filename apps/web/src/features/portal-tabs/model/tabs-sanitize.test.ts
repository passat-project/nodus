// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { usePortalTabsStore } from './tabs-store.js';

/** Состав вкладок «id:url», pinned — с суффиксом *. */
function strip(): string {
  return usePortalTabsStore
    .getState()
    .tabs.map((t) => `${t.id}:${t.url}${t.pinned ? '*' : ''}`)
    .join(' | ');
}

/** Сбрасывает стор вкладок между тестами. */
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

beforeEach(() => {
  window.localStorage.clear();
  resetStore();
});

afterEach(() => {
  window.localStorage.clear();
  resetStore();
});

describe('tabs-sanitize: санация устаревших маршрутов (#1290)', () => {
  const isKnown = (url: string) =>
    !url.startsWith('/employees') && !url.startsWith('/kb') && !url.startsWith('/ghost');

  it('единственная мёртвая вкладка (включая закреплённую) заменяется на fallbackUrl', () => {
    usePortalTabsStore.setState({
      tabs: [{ id: 'old', url: '/employees?view=structure', pinned: true }],
      activeId: 'old',
      histories: { old: { entries: ['/employees?view=structure'], index: 0 } },
    });
    usePortalTabsStore.getState().sanitizeTabs(isKnown, '/home');
    const state = usePortalTabsStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBe('/home');
    expect(state.tabs[0]!.pinned).toBe(false);
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.mountedIds).toEqual([state.tabs[0]!.id]);
  });

  it('активная мёртвая среди живых — удаляется, активируется ближайший сосед слева/справа', () => {
    usePortalTabsStore.setState({
      tabs: [
        { id: 'a', url: '/home', pinned: false },
        { id: 'b', url: '/employees', pinned: false },
        { id: 'c', url: '/tasks', pinned: false },
      ],
      activeId: 'b',
      histories: {},
    });
    usePortalTabsStore.getState().sanitizeTabs(isKnown, '/home');
    expect(strip()).toBe('a:/home | c:/tasks');
    expect(usePortalTabsStore.getState().activeId).toBe('a');

    // Когда удалена первая и она активна — активируется сосед справа.
    usePortalTabsStore.setState({
      tabs: [
        { id: 'x', url: '/kb/pages/1', pinned: true },
        { id: 'c', url: '/tasks', pinned: false },
      ],
      activeId: 'x',
      histories: {},
    });
    usePortalTabsStore.getState().sanitizeTabs(isKnown, '/home');
    expect(strip()).toBe('c:/tasks');
    expect(usePortalTabsStore.getState().activeId).toBe('c');
  });

  it('чистит битые записи из истории выживших вкладок, сохраняя указатель на текущий адрес', () => {
    usePortalTabsStore.setState({
      tabs: [
        { id: 'a', url: '/tasks', pinned: false },
        { id: 'dead', url: '/employees', pinned: true },
      ],
      activeId: 'a',
      histories: {
        a: { entries: ['/home', '/employees', '/tasks', '/kb'], index: 2 },
        dead: { entries: ['/employees'], index: 0 },
      },
    });
    usePortalTabsStore.getState().sanitizeTabs(isKnown, '/home');
    const state = usePortalTabsStore.getState();
    expect(strip()).toBe('a:/tasks');
    expect(state.histories['dead']).toBeUndefined();
    expect(state.histories['a']).toEqual({ entries: ['/home', '/tasks'], index: 1 });
  });

  it('когда всё валидно или стор пуст — no-op без лишнего обновления', () => {
    usePortalTabsStore.getState().sanitizeTabs(isKnown, '/home');
    expect(usePortalTabsStore.getState().tabs).toEqual([]);

    usePortalTabsStore.setState({
      tabs: [
        { id: 'a', url: '/home', pinned: false },
        { id: 'b', url: '/tasks', pinned: false },
      ],
      activeId: 'b',
      histories: {
        a: { entries: ['/home'], index: 0 },
        b: { entries: ['/home', '/tasks'], index: 1 },
      },
    });
    const tabsBefore = usePortalTabsStore.getState().tabs;
    usePortalTabsStore.getState().sanitizeTabs(isKnown, '/home');
    expect(usePortalTabsStore.getState().tabs).toBe(tabsBefore);
  });

  it('replaceActiveUrl сбрасывает адрес, историю и сессионный заголовок активной вкладки', () => {
    usePortalTabsStore.setState({
      tabs: [{ id: 'b', url: '/chat/123', pinned: false, title: 'Чат·Иван' }],
      activeId: 'b',
      histories: { b: { entries: ['/home', '/chat/123'], index: 1 } },
    });
    usePortalTabsStore.getState().replaceActiveUrl('/home');
    const state = usePortalTabsStore.getState();
    expect(state.tabs[0]!.url).toBe('/home');
    expect(state.tabs[0]!.title).toBeUndefined();
    expect(state.histories['b']).toEqual({ entries: ['/home'], index: 0 });
  });
});
