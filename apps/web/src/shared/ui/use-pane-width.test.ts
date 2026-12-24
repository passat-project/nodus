// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MIN_THREAD_W,
  THREAD_DEFAULT_W,
  THREAD_MAX_W,
  threadMaxW,
  threadWidth,
} from '../chat/channel-layout.js';
import { clampPaneWidth, usePaneWidth } from './use-pane-width.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('clampPaneWidth', () => {
  it('держит границы min/max', () => {
    expect(clampPaneWidth(100, 340, 720)).toBe(340);
    expect(clampPaneWidth(900, 340, 720)).toBe(720);
    expect(clampPaneWidth(500, 340, 720)).toBe(500);
  });

  it('вырожденный контейнер (max < min): min побеждает', () => {
    expect(clampPaneWidth(500, 340, 200)).toBe(340);
  });

  it('запомненная ширина клампится живым пределом контейнера: drag стартует от эффективной ширины без скачка', () => {
    const containerW = 700;
    const maxW = threadMaxW(containerW);
    const clamped = clampPaneWidth(THREAD_DEFAULT_W, MIN_THREAD_W, maxW);
    expect(clamped).toBe(threadWidth(clamped, containerW));
  });

  it('предел не теряет потолок THREAD_MAX_W на широком мониторе', () => {
    expect(threadMaxW(2560)).toBe(THREAD_MAX_W);
  });
});

describe('usePaneWidth', () => {
  it('временное сужение клампит эффективную ширину, но запомненная возвращается при расширении', () => {
    localStorage.setItem('nodus-thread-w-v2', String(THREAD_DEFAULT_W));
    const paneRef = { current: document.createElement('div') };
    const { result, rerender } = renderHook(
      ({ maxW }: { maxW: number }) =>
        usePaneWidth({
          storeKey: 'nodus-thread-w-v2',
          defaultW: THREAD_DEFAULT_W,
          minW: MIN_THREAD_W,
          maxW,
          paneRef,
        }),
      { initialProps: { maxW: MIN_THREAD_W + 50 } },
    );

    expect(result.current.width).toBe(MIN_THREAD_W + 50);
    rerender({ maxW: 720 });
    expect(result.current.width).toBe(THREAD_DEFAULT_W);
  });
});
