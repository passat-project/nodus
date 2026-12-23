// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useActionBarWidth } from './use-action-bar-width.js';

function mockMetrics(el: HTMLElement, width: number) {
  el.getBoundingClientRect = () =>
    ({
      width,
      height: 36,
      top: 0,
      left: 0,
      right: width,
      bottom: 36,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe('useActionBarWidth — пауза на время ручного drag перегородки (#1539)', () => {
  it('откладывает смену compact до pointerup', () => {
    const callbacks: Array<() => void> = [];
    const prevResize = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(() => cb([], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const container = document.createElement('div');
      container.style.paddingLeft = '20px';
      container.style.paddingRight = '20px';
      Object.defineProperty(container, 'clientWidth', { value: 200, configurable: true });
      const btn = document.createElement('button');
      btn.setAttribute('data-action-primary', '');
      btn.setAttribute('aria-label', 'Действие');
      mockMetrics(btn, 200);
      container.appendChild(btn);

      const { result, rerender } = renderHook(
        ({ paused }: { paused: boolean }) => useActionBarWidth(true, { paused }),
        { initialProps: { paused: false } },
      );
      act(() => {
        result.current.ref(container);
      });
      expect(result.current.compact).toBe(true);

      rerender({ paused: true });
      Object.defineProperty(container, 'clientWidth', { value: 400, configurable: true });
      act(() => {
        callbacks.forEach((cb) => cb());
      });
      expect(result.current.compact).toBe(true); // отложено до pointerup

      rerender({ paused: false });
      expect(result.current.compact).toBe(false);
    } finally {
      globalThis.ResizeObserver = prevResize;
    }
  });
});
