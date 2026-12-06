// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockIsDesktopShell = vi.fn(() => false);

vi.mock('../desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => mockIsDesktopShell(),
}));

import {
  COARSE_POINTER_QUERY,
  MOBILE_MEDIA_QUERY,
  isCoarsePointer,
  isMobileViewport,
  isTouchOrMobile,
  useIsCoarsePointer,
  useIsMobile,
  useIsTouchOrMobile,
} from './use-mobile.js';

interface MockMediaQueryList {
  matches: boolean;
  media: string;
  listeners: Set<() => void>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  trigger: (next: boolean) => void;
}

/** Создаёт управляемую заглушку `window.matchMedia` по строкам медиа-запросов. */
function installMatchMedia(initial: Record<string, boolean>) {
  const entries = new Map<string, MockMediaQueryList>();

  const getOrCreate = (query: string): MockMediaQueryList => {
    const existing = entries.get(query);
    if (existing) return existing;
    const listeners = new Set<() => void>();
    const mql: MockMediaQueryList = {
      matches: Boolean(initial[query]),
      media: query,
      listeners,
      addEventListener: vi.fn((_event: string, cb: () => void) => listeners.add(cb)),
      removeEventListener: vi.fn((_event: string, cb: () => void) => listeners.delete(cb)),
      trigger(next: boolean) {
        this.matches = next;
        for (const cb of [...listeners]) cb();
      },
    };
    entries.set(query, mql);
    return mql;
  };

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => getOrCreate(query)),
  });

  return { getOrCreate };
}

describe('use-mobile', () => {
  beforeEach(() => {
    mockIsDesktopShell.mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('определяет мобильный вьюпорт и сенсорный указатель по matchMedia', () => {
    installMatchMedia({
      [MOBILE_MEDIA_QUERY]: true,
      [COARSE_POINTER_QUERY]: false,
    });
    expect(isMobileViewport()).toBe(true);
    expect(isCoarsePointer()).toBe(false);
    expect(isTouchOrMobile()).toBe(true);
  });

  it('отключает мобильный и сенсорный режим внутри оболочки Tauri', () => {
    mockIsDesktopShell.mockReturnValue(true);
    installMatchMedia({
      [MOBILE_MEDIA_QUERY]: true,
      [COARSE_POINTER_QUERY]: true,
    });
    expect(isMobileViewport()).toBe(false);
    expect(isCoarsePointer()).toBe(false);
    expect(isTouchOrMobile()).toBe(false);
  });

  it('реактивно обновляет хуки useIsMobile, useIsCoarsePointer и useIsTouchOrMobile', () => {
    const mm = installMatchMedia({
      [MOBILE_MEDIA_QUERY]: false,
      [COARSE_POINTER_QUERY]: false,
    });

    const { result } = renderHook(() => ({
      mobile: useIsMobile(),
      coarse: useIsCoarsePointer(),
      touchOrMobile: useIsTouchOrMobile(),
    }));

    expect(result.current).toEqual({ mobile: false, coarse: false, touchOrMobile: false });

    act(() => {
      mm.getOrCreate(MOBILE_MEDIA_QUERY).trigger(true);
    });
    expect(result.current).toEqual({ mobile: true, coarse: false, touchOrMobile: true });

    act(() => {
      mm.getOrCreate(MOBILE_MEDIA_QUERY).trigger(false);
      mm.getOrCreate(COARSE_POINTER_QUERY).trigger(true);
    });
    expect(result.current).toEqual({ mobile: false, coarse: true, touchOrMobile: true });
  });
});
