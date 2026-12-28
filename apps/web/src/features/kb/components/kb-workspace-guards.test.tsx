// @vitest-environment jsdom
import { Activity } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerMountedTabsChecker, TabContextProvider } from '../../../shared/lib/tab-context.js';
import { clearAllTabDirtyAndDispose, isTabDirty } from '../../../shared/lib/tab-dirty-registry.js';
import { registerActiveTabIdSource } from '../../../shared/lib/tab-scoped-store.js';

/** Последние опции `useBlocker`: проверяем сам shouldBlockFn KB-гарда. */
const h = vi.hoisted(() => ({
  options: null as null | {
    shouldBlockFn?: (args: {
      current: { pathname: string };
      next: { pathname: string };
    }) => boolean;
  },
}));

vi.mock('@tanstack/react-router', () => ({
  useBlocker: (options: typeof h.options) => {
    h.options = options;
  },
}));

import { KbUnsavedNavigationGuard } from './kb-workspace-guards.js';

afterEach(() => {
  cleanup();
  h.options = null;
  registerMountedTabsChecker(null);
  clearAllTabDirtyAndDispose();
  delete (window as unknown as Record<string, unknown>).nodusDesktop;
  vi.restoreAllMocks();
});

function shouldBlock(current = '/company/kb/pages/a', next = '/letters'): boolean {
  if (!h.options?.shouldBlockFn) throw new Error('useBlocker не вызван');
  return h.options.shouldBlockFn({ current: { pathname: current }, next: { pathname: next } });
}

describe('KbUnsavedNavigationGuard: защита черновика БЗ при SPA-переходе', () => {
  it('отмена confirm блокирует переход и сохраняет dirtyRef', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const dirtyRef = { current: true };
    render(<KbUnsavedNavigationGuard dirty dirtyRef={dirtyRef} enableRouterBlocker />);
    expect(shouldBlock()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(dirtyRef.current).toBe(true);
  });

  it('подтверждение confirm разрешает переход и сбрасывает dirtyRef', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const dirtyRef = { current: true };
    render(<KbUnsavedNavigationGuard dirty dirtyRef={dirtyRef} enableRouterBlocker />);
    expect(shouldBlock()).toBe(false);
    expect(dirtyRef.current).toBe(false);
  });

  it('без изменений или при смене только search блокер не вмешивается', () => {
    const dirtyRef = { current: false };
    render(<KbUnsavedNavigationGuard dirty dirtyRef={dirtyRef} enableRouterBlocker />);
    expect(shouldBlock()).toBe(false);
  });

  it('сохраняет tabDirty при скрытии в <Activity>, но снимает при реальном unmount в активной вкладке (#1992)', () => {
    (window as unknown as Record<string, unknown>).nodusDesktop = {
      shellVersion: '1.0.22',
      platform: 'windows',
    };
    let activeTab: string | null = 't1';
    const listeners = new Set<() => void>();
    registerMountedTabsChecker((id) => id === 't1' || id === 't2');
    const unsub = registerActiveTabIdSource({
      getActiveTabId: () => activeTab,
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    });
    const dirtyRef = { current: true };
    const tree = (mode: 'visible' | 'hidden', show = true) => (
      <Activity mode={mode}>
        <TabContextProvider tabId="t1" isActive={mode === 'visible'}>
          {show ? (
            <KbUnsavedNavigationGuard dirty dirtyRef={dirtyRef} enableRouterBlocker={false} />
          ) : null}
        </TabContextProvider>
      </Activity>
    );

    const { rerender } = render(tree('visible'));
    expect(isTabDirty('t1')).toBe(true);

    // Скрытие вкладки t1 в Activity: activeTab -> t2, dirty сохраняется!
    act(() => {
      activeTab = 't2';
      for (const fn of [...listeners]) fn();
      rerender(tree('hidden'));
    });
    expect(isTabDirty('t1')).toBe(true);

    // Возврат на t1 и реальный unmount (переход на другой раздел внутри активной t1): dirty снимается!
    act(() => {
      activeTab = 't1';
      for (const fn of [...listeners]) fn();
      rerender(tree('visible', true));
    });
    act(() => {
      rerender(tree('visible', false));
    });
    expect(isTabDirty('t1')).toBe(false);
    unsub();
  });
});
