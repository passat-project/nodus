// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setCurrentUserId } from '../../../shared/lib/current-user-id.js';
import { rehydrateForUser, usePortalTabsStore } from './tabs-store.js';

function resetStore(): void {
  usePortalTabsStore.getState().settlePendingNavigation();
  usePortalTabsStore.setState({ tabs: [], activeId: null, histories: {}, navSeq: 0 });
}

function seedThree(): void {
  usePortalTabsStore.setState({
    tabs: [
      { id: 'a', url: '/home', pinned: false },
      { id: 'b', url: '/tasks?view=kanban', pinned: false },
      { id: 'c', url: '/letters', pinned: false },
    ],
    activeId: 'b',
    histories: {
      a: { entries: ['/home'], index: 0 },
      b: { entries: ['/home', '/tasks?view=kanban'], index: 1 },
      c: { entries: ['/letters'], index: 0 },
    },
    navSeq: 0,
  });
}

beforeEach(() => {
  setCurrentUserId(null);
  window.localStorage.clear();
  resetStore();
});

afterEach(() => {
  setCurrentUserId(null);
  window.localStorage.clear();
  resetStore();
});

describe('tabs-store: снимок намерения при блокировке ухода (#1544)', () => {
  it('блокировка ухода откатывает открытие активной вкладки, подтверждение — применяет', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    const id = store.openTab('/letters?tab=incoming');
    expect(usePortalTabsStore.getState().activeId).toBe(id);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(4);
    store.rollbackPendingNavigation();
    expect(usePortalTabsStore.getState().activeId).toBe('b');
    expect(usePortalTabsStore.getState().tabs).toHaveLength(3);
    store.applyPendingNavigation();
    expect(usePortalTabsStore.getState().activeId).toBe(id);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(4);
  });

  it('отмена закрытия активной вкладки возвращает её на прежнее место и в историю', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.closeTab('b');
    expect(usePortalTabsStore.getState().activeId).toBe('a');
    expect(usePortalTabsStore.getState().tabs.map((t) => t.id)).toEqual(['a', 'c']);
    store.discardPendingNavigation();
    const state = usePortalTabsStore.getState();
    expect(state.activeId).toBe('b');
    expect(state.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(state.histories['b']).toEqual({
      entries: ['/home', '/tasks?view=kanban'],
      index: 1,
    });
  });

  it('блокировка back/switchTab откатывает активную вкладку/историю, navSeq монотонный', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.back();
    expect(usePortalTabsStore.getState().histories['b']!.index).toBe(0);
    const seq = usePortalTabsStore.getState().navSeq;
    store.rollbackPendingNavigation();
    expect(usePortalTabsStore.getState().histories['b']!.index).toBe(1);
    expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 'b')?.url).toBe(
      '/tasks?view=kanban',
    );
    expect(usePortalTabsStore.getState().navSeq).toBe(seq);
    store.switchTab('c');
    expect(usePortalTabsStore.getState().activeId).toBe('c');
    store.rollbackPendingNavigation();
    expect(usePortalTabsStore.getState().activeId).toBe('b');
    store.discardPendingNavigation();
    expect(usePortalTabsStore.getState().activeId).toBe('b');
  });

  it('activate без смены URL не оставляет снимок, activate активной — очищает старый', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.switchTab('c');
    // Вызов activate на уже активной вкладке не должен оставлять старый снимок.
    store.activate('c');
    store.discardPendingNavigation();
    expect(usePortalTabsStore.getState().activeId).toBe('c');

    usePortalTabsStore.setState({
      tabs: [
        { id: 'x', url: '/home', pinned: false },
        { id: 'y', url: '/home', pinned: false },
      ],
      activeId: 'x',
      histories: {
        x: { entries: ['/home'], index: 0 },
        y: { entries: ['/home'], index: 0 },
      },
      navSeq: 0,
    });
    usePortalTabsStore.getState().activate('y');
    expect(usePortalTabsStore.getState().activeId).toBe('y');
    usePortalTabsStore.getState().rollbackPendingNavigation();
    expect(usePortalTabsStore.getState().activeId).toBe('y');
  });

  it('rehydrateForUser сбрасывает незавершённый снимок между пользователями', () => {
    seedThree();
    usePortalTabsStore.getState().switchTab('c');
    setCurrentUserId('user-b');
    rehydrateForUser('user-b');
    expect(usePortalTabsStore.getState().tabs).toEqual([]);
    // Если снимок утёк, applyPendingNavigation вернул бы вкладки прошлого пользователя.
    usePortalTabsStore.getState().applyPendingNavigation();
    expect(usePortalTabsStore.getState().tabs).toEqual([]);
    expect(usePortalTabsStore.getState().activeId).toBeNull();
  });
});
