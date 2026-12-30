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

describe('useActionBarWidth — живой compact при drag и защита от застревания (#1539, #2067)', () => {
  it('во время drag замораживает requiredWidth, но переключает compact живьём без застревания', () => {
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
      Object.defineProperty(container, 'clientWidth', { value: 420, configurable: true });
      const primary = document.createElement('button');
      primary.setAttribute('data-action-primary', '');
      primary.setAttribute('aria-label', 'На проверку');
      mockMetrics(primary, 160);
      const secondary = document.createElement('button');
      secondary.setAttribute('data-bar-slot', 'secondary');
      secondary.setAttribute('aria-label', 'Приостановить');
      mockMetrics(secondary, 140);
      container.append(primary, secondary);

      const { result, rerender } = renderHook(
        ({ paused }: { paused: boolean }) => useActionBarWidth(true, { paused }),
        { initialProps: { paused: false } },
      );
      act(() => {
        result.current.ref(container);
      });
      // 40 + 160 + 140 + 8 = 348 <= 420 → полный режим.
      expect(result.current.requiredWidth).toBe(348);
      expect(result.current.compact).toBe(false);

      // Начали drag влево (paused = true): compact включается сразу при сужении < 348,
      // а requiredWidth остаётся замороженным до pointerup (не перезаписывает style.width).
      rerender({ paused: true });
      Object.defineProperty(container, 'clientWidth', { value: 260, configurable: true });
      act(() => {
        callbacks.forEach((cb) => cb());
      });
      expect(result.current.compact).toBe(true);
      expect(result.current.requiredWidth).toBe(348);

      // Расширяем обратно вправо во время drag (>= 348): кнопка сразу раскрывается.
      Object.defineProperty(container, 'clientWidth', { value: 380, configurable: true });
      act(() => {
        callbacks.forEach((cb) => cb());
      });
      expect(result.current.compact).toBe(false);

      // Завершаем drag — замеры актуализируются без застревания.
      rerender({ paused: false });
      expect(result.current.compact).toBe(false);
      expect(result.current.requiredWidth).toBe(348);
    } finally {
      globalThis.ResizeObserver = prevResize;
    }
  });

  it('не перезаписывает порог requiredWidth пережатым замером при неизменном составе кнопок (#2067)', () => {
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
      Object.defineProperty(container, 'clientWidth', { value: 420, configurable: true });
      const primary = document.createElement('button');
      primary.setAttribute('data-action-primary', '');
      primary.setAttribute('aria-label', 'На проверку');
      mockMetrics(primary, 160);
      const secondary = document.createElement('button');
      secondary.setAttribute('data-bar-slot', 'secondary');
      secondary.setAttribute('aria-label', 'Приостановить');
      mockMetrics(secondary, 140);
      container.append(primary, secondary);

      const { result } = renderHook(() => useActionBarWidth(true, { paused: false }));
      act(() => {
        result.current.ref(container);
      });
      expect(result.current.requiredWidth).toBe(348);
      expect(result.current.compact).toBe(false);

      // Контейнер резко сжался, и пережатая кнопка дала завышенный замер (280 вместо 140),
      // но состав кнопок (signature) не менялся — порог 348 не должен завышаться!
      mockMetrics(secondary, 280);
      Object.defineProperty(container, 'clientWidth', { value: 260, configurable: true });
      act(() => {
        callbacks.forEach((cb) => cb());
      });
      expect(result.current.compact).toBe(true);
      expect(result.current.requiredWidth).toBe(348);

      // При обратном расширении до 360 (>= 348, хотя меньше искажённого 488) compact выключается.
      mockMetrics(secondary, 140);
      Object.defineProperty(container, 'clientWidth', { value: 360, configurable: true });
      act(() => {
        callbacks.forEach((cb) => cb());
      });
      expect(result.current.compact).toBe(false);
    } finally {
      globalThis.ResizeObserver = prevResize;
    }
  });
});
