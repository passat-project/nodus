// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockIsDesktopShell = vi.fn(() => false);

vi.mock('../desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => mockIsDesktopShell(),
}));

import { useAppBadge } from './use-app-badge.js';

describe('useAppBadge', () => {
  const setAppBadge = vi.fn();
  const clearAppBadge = vi.fn();

  beforeEach(() => {
    mockIsDesktopShell.mockReturnValue(false);
    setAppBadge.mockReset().mockResolvedValue(undefined);
    clearAppBadge.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: setAppBadge });
    Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: clearAppBadge });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('выставляет числовой бейдж при count > 0 и очищает при count === 0', () => {
    const { rerender } = renderHook(({ count }) => useAppBadge(count), {
      initialProps: { count: 5 },
    });
    expect(setAppBadge).toHaveBeenCalledWith(5);
    expect(clearAppBadge).not.toHaveBeenCalled();

    rerender({ count: 0 });
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it('очищает бейдж при размонтировании (выход или истечение сессии, AUD-005)', () => {
    const { unmount } = renderHook(() => useAppBadge(3));
    expect(setAppBadge).toHaveBeenCalledWith(3);
    expect(clearAppBadge).not.toHaveBeenCalled();

    unmount();
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it('не вызывает Badging API внутри десктопной оболочки Tauri', () => {
    mockIsDesktopShell.mockReturnValue(true);
    const { unmount } = renderHook(() => useAppBadge(7));
    unmount();
    expect(setAppBadge).not.toHaveBeenCalled();
    expect(clearAppBadge).not.toHaveBeenCalled();
  });
});
