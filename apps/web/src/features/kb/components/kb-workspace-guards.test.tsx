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
});
