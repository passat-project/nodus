// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

import { registerTabBridge } from '../../../shared/lib/tab-bridge.js';
import { KbUnsavedNavigationGuard } from './kb-workspace-guards.js';

afterEach(() => {
  cleanup();
  h.options = null;
  vi.restoreAllMocks();
});

function shouldBlock(current = '/company/kb/pages/a', next = '/letters'): boolean {
  if (!h.options?.shouldBlockFn) throw new Error('useBlocker не вызван');
  return h.options.shouldBlockFn({ current: { pathname: current }, next: { pathname: next } });
}

describe('KbUnsavedNavigationGuard: решения уходят в мост вкладок (#1544)', () => {
  it('отмена confirm блокирует переход и откатывает вкладку (cancel)', () => {
    const decisions: string[] = [];
    const unregister = registerTabBridge({
      openInNewTab: () => {},
      openOrFocusTab: () => {},
      setActiveTabTitle: () => {},
      onNavigationGuardDecision: (decision) => decisions.push(decision),
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const dirtyRef = { current: true };
    try {
      render(<KbUnsavedNavigationGuard dirty dirtyRef={dirtyRef} enableRouterBlocker />);
      expect(shouldBlock()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(decisions).toEqual(['cancel']);
      expect(dirtyRef.current).toBe(true);
    } finally {
      unregister();
    }
  });

  it('подтверждение confirm разрешает переход и применяет намерение (proceed)', () => {
    const decisions: string[] = [];
    const unregister = registerTabBridge({
      openInNewTab: () => {},
      openOrFocusTab: () => {},
      setActiveTabTitle: () => {},
      onNavigationGuardDecision: (decision) => decisions.push(decision),
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const dirtyRef = { current: true };
    try {
      render(<KbUnsavedNavigationGuard dirty dirtyRef={dirtyRef} enableRouterBlocker />);
      expect(shouldBlock()).toBe(false);
      expect(decisions).toEqual(['proceed']);
      expect(dirtyRef.current).toBe(false);
    } finally {
      unregister();
    }
  });

  it('без изменений или при смене только search блокер не вмешивается', () => {
    const decisions: string[] = [];
    const unregister = registerTabBridge({
      openInNewTab: () => {},
      openOrFocusTab: () => {},
      setActiveTabTitle: () => {},
      onNavigationGuardDecision: (decision) => decisions.push(decision),
    });
    const dirtyRef = { current: false };
    try {
      render(<KbUnsavedNavigationGuard dirty dirtyRef={dirtyRef} enableRouterBlocker />);
      expect(shouldBlock()).toBe(false);
      expect(decisions).toEqual([]);
    } finally {
      unregister();
    }
  });
});
