// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearAllTabDirtyAndDispose,
  onTabDispose,
  setTabDirty,
} from '../../../shared/lib/tab-dirty-registry.js';
import { MAX_WARM_TABS, TAB_SLEEP_IDLE_MS, usePortalTabsStore } from './tabs-store.js';

function resetAll(): void {
  clearAllTabDirtyAndDispose();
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
  resetAll();
});

afterEach(() => {
  resetAll();
  window.localStorage.clear();
});

describe('Sleeping Tabs: пул тёплых вкладок, простой и защита dirty (Р11 #1992)', () => {
  it('фоновая вкладка openTab(focus:false) создаётся спящей и просыпается при первом switchTab', () => {
    usePortalTabsStore.getState().seedFromLocation('/home');
    const bgId = usePortalTabsStore.getState().openTab('/tasks?view=kanban', { focus: false });

    expect(usePortalTabsStore.getState().mountedIds).not.toContain(bgId);

    usePortalTabsStore.getState().switchTab(bgId);
    expect(usePortalTabsStore.getState().activeId).toBe(bgId);
    expect(usePortalTabsStore.getState().mountedIds).toContain(bgId);
  });

  it('при превышении MAX_WARM_TABS (12) синхронно вытесняет самую старую неактивную чистую вкладку, но НЕ dirty', () => {
    const nowSpy = vi.spyOn(Date, 'now');
    let clock = 10_000;
    nowSpy.mockImplementation(() => {
      clock += 100;
      return clock;
    });

    try {
      usePortalTabsStore.getState().seedFromLocation('/home');
      const dirtyOldId = usePortalTabsStore.getState().activeId!;
      setTabDirty(dirtyOldId, 'kb-editor', true);

      const cleanOldId = usePortalTabsStore.getState().openTab('/letters');
      const disposed = vi.fn();
      onTabDispose(cleanOldId, disposed);

      // Добиваем историю cleanOldId до 2 записей — после усыпления история должна выжить!
      usePortalTabsStore
        .getState()
        .syncHistoryFromRouter(cleanOldId, ['/home', '/letters'], 1, '/letters');

      // Открываем ещё MAX_WARM_TABS - 1 вкладок, чтобы превысить лимит 12.
      for (let i = 0; i < MAX_WARM_TABS - 1; i += 1) {
        usePortalTabsStore.getState().openTab(`/tasks?i=${i}`);
      }

      const state = usePortalTabsStore.getState();
      expect(state.mountedIds.length).toBeLessThanOrEqual(MAX_WARM_TABS);
      // Грязная самая старая вкладка защищена от вытеснения.
      expect(state.mountedIds).toContain(dirtyOldId);
      // Чистая старая вкладка вытеснена, её ресурсы освобождены, но история сохранена.
      expect(state.mountedIds).not.toContain(cleanOldId);
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(state.histories[cleanOldId]).toEqual({ entries: ['/home', '/letters'], index: 1 });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('sleepIdleTabs усыпляет неактивные чистые вкладки старше 30 мин, пропуская активную и dirty', () => {
    const base = 1_000_000;
    usePortalTabsStore.setState({
      tabs: [
        { id: 'active', url: '/home', pinned: false },
        { id: 'old-clean', url: '/tasks', pinned: false },
        { id: 'old-dirty', url: '/company/kb', pinned: false },
        { id: 'recent', url: '/letters', pinned: false },
      ],
      activeId: 'active',
      mountedIds: ['active', 'old-clean', 'old-dirty', 'recent'],
      lastActiveAt: {
        active: base - TAB_SLEEP_IDLE_MS - 5_000,
        'old-clean': base - TAB_SLEEP_IDLE_MS - 1_000,
        'old-dirty': base - TAB_SLEEP_IDLE_MS - 1_000,
        recent: base - 60_000,
      },
      histories: {
        'old-clean': { entries: ['/home', '/tasks'], index: 1 },
      },
    });
    setTabDirty('old-dirty', 'office-edit', true);

    const onCleanDispose = vi.fn();
    onTabDispose('old-clean', onCleanDispose);

    const slept = usePortalTabsStore.getState().sleepIdleTabs(base, TAB_SLEEP_IDLE_MS);

    expect(slept).toEqual(['old-clean']);
    expect(onCleanDispose).toHaveBeenCalledTimes(1);
    expect(usePortalTabsStore.getState().mountedIds).toEqual(['active', 'old-dirty', 'recent']);
    expect(usePortalTabsStore.getState().histories['old-clean']).toEqual({
      entries: ['/home', '/tasks'],
      index: 1,
    });
  });

  it('bumpReloadNonce освобождает ресурсы вкладки и увеличивает счётчик reloadNonce', () => {
    usePortalTabsStore.getState().seedFromLocation('/tasks');
    const id = usePortalTabsStore.getState().activeId!;
    const disposed = vi.fn();
    onTabDispose(id, disposed);

    usePortalTabsStore.getState().bumpReloadNonce(id);

    expect(disposed).toHaveBeenCalledTimes(1);
    expect(usePortalTabsStore.getState().reloadNonce[id]).toBe(1);
  });
});
