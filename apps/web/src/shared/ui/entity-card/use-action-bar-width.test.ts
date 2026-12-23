// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  measureActionBarWidth,
  measurePrimaryActionMinWidth,
  resolveAutoDataWidths,
  useActionBarWidth,
} from './use-action-bar-width.js';

/** Назначает геометрические метрики элементу в jsdom для имитации layout. */
function mockMetrics(
  el: HTMLElement,
  {
    width,
    clientWidth,
    scrollWidth,
  }: { width: number; clientWidth?: number; scrollWidth?: number },
) {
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
  if (clientWidth !== undefined) {
    Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true });
  }
  if (scrollWidth !== undefined) {
    Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true });
  }
}

describe('measureActionBarWidth — расчёт ширины левой панели под кнопки', () => {
  it('складывает видимые кнопки, таймер, gap и padding контейнера, пропуская спейсер', () => {
    const container = document.createElement('div');
    container.style.paddingLeft = '20px';
    container.style.paddingRight = '20px';

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.columnGap = '6px';
    container.appendChild(row);

    const btn1 = document.createElement('button');
    mockMetrics(btn1, { width: 150 });
    const btn2 = document.createElement('button');
    mockMetrics(btn2, { width: 130 });
    const btn3 = document.createElement('button');
    mockMetrics(btn3, { width: 100 });
    const spacer = document.createElement('span');
    spacer.setAttribute('data-bar-spacer', '');
    mockMetrics(spacer, { width: 200 });
    const timer = document.createElement('span');
    mockMetrics(timer, { width: 80 });

    row.append(btn1, btn2, btn3, spacer, timer);

    // 20 + 20 (padding) + (150 + 130 + 100 + 80) + 3 * 6 (gaps) + 8 (запас) = 526
    expect(measureActionBarWidth(container)).toBe(526);
  });

  it('добавляет недостающую ширину для сжатых кнопок с .truncate', () => {
    const container = document.createElement('div');
    container.style.paddingLeft = '20px';
    container.style.paddingRight = '20px';

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.columnGap = '6px';
    container.appendChild(row);

    const btn = document.createElement('button');
    mockMetrics(btn, { width: 100 });
    const label = document.createElement('span');
    label.className = 'truncate';
    mockMetrics(label, { width: 60, clientWidth: 60, scrollWidth: 140 });
    btn.appendChild(label);

    const timer = document.createElement('span');
    mockMetrics(timer, { width: 80 });

    row.append(btn, timer);

    // 40 (padding) + (100 + (140 - 60)) + 80 + 6 (gap) + 8 = 314
    expect(measureActionBarWidth(container)).toBe(314);
  });

  it('ограничивает добавку по max-width, чтобы сверхдлинные подписи не раздували панель', () => {
    const container = document.createElement('div');
    const row = document.createElement('div');
    row.style.display = 'flex';
    container.appendChild(row);

    const btn = document.createElement('button');
    mockMetrics(btn, { width: 100 });
    const label = document.createElement('span');
    label.className = 'truncate';
    label.style.maxWidth = '200px';
    mockMetrics(label, { width: 80, clientWidth: 80, scrollWidth: 450 });
    btn.appendChild(label);
    row.append(btn);

    // 100 + (200 - 80) + 8 = 228
    expect(measureActionBarWidth(container)).toBe(228);
  });

  it('пропускает скрытые кнопки (display: none)', () => {
    const container = document.createElement('div');
    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.columnGap = '6px';
    container.appendChild(row);

    const visibleBtn = document.createElement('button');
    mockMetrics(visibleBtn, { width: 120 });
    const hiddenBtn = document.createElement('button');
    hiddenBtn.style.display = 'none';
    mockMetrics(hiddenBtn, { width: 150 });
    row.append(visibleBtn, hiddenBtn);

    // Только 120 + 8 = 128 (без gap и скрытой кнопки)
    expect(measureActionBarWidth(container)).toBe(128);
  });
});

describe('measurePrimaryActionMinWidth и resolveAutoDataWidths (#1539)', () => {
  it('мерит ширину primary-кнопки вместе с отступами бара и запасом', () => {
    const container = document.createElement('div');
    container.style.paddingLeft = '20px';
    container.style.paddingRight = '20px';
    const row = document.createElement('div');
    row.style.display = 'flex';
    container.appendChild(row);
    const primary = document.createElement('button');
    primary.setAttribute('data-action-primary', '');
    mockMetrics(primary, { width: 210 });
    const secondary = document.createElement('button');
    mockMetrics(secondary, { width: 90 });
    row.append(primary, secondary);

    // 20 + 20 (padding) + 210 (primary) + 8 (запас); вторичные не учитываются.
    expect(measurePrimaryActionMinWidth(container)).toBe(258);
    expect(measurePrimaryActionMinWidth(document.createElement('div'))).toBe(0);
  });

  it('держит пол панели по primary и не поднимает его из-за компактной ширины', () => {
    expect(
      resolveAutoDataWidths({
        requiredActionW: 500,
        primaryMinWidth: 380,
        rowWidth: 1400,
        userWidth: 300,
      }),
    ).toEqual({ dataPref: 380, dataMin: 380, minWidth: 380 });

    expect(
      resolveAutoDataWidths({
        requiredActionW: 500,
        primaryMinWidth: 300,
        rowWidth: 1400,
        userWidth: 300,
      }),
    ).toEqual({ dataPref: 320, dataMin: 320, minWidth: 320 });

    expect(
      resolveAutoDataWidths({
        requiredActionW: 500,
        primaryMinWidth: 360,
        rowWidth: 500,
        userWidth: undefined,
      }),
    ).toEqual({ dataPref: 500, dataMin: 360, minWidth: 360 });
  });

  it('в авто-режиме на широком ряде отдаёт ручной пол по primary, а не полную ширину бара (#1539)', () => {
    expect(
      resolveAutoDataWidths({
        requiredActionW: 500,
        primaryMinWidth: 360,
        rowWidth: 1400,
        userWidth: undefined,
      }),
    ).toEqual({ dataPref: 500, dataMin: 500, minWidth: 360 });
  });
});

describe('useActionBarWidth — хук', () => {
  function mockResizeObserver() {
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
    return {
      trigger: () => {
        act(() => {
          callbacks.forEach((cb) => cb());
        });
      },
      restore: () => {
        globalThis.ResizeObserver = prevResize;
      },
    };
  }

  it('возвращает undefined при enabled = false', () => {
    const container = document.createElement('div');
    const btn = document.createElement('button');
    mockMetrics(btn, { width: 200 });
    container.appendChild(btn);

    const { result } = renderHook(() => useActionBarWidth(false));
    act(() => {
      result.current.ref(container);
    });
    expect(result.current.requiredWidth).toBeUndefined();
  });

  it('возвращает измеренную ширину при enabled = true, даже если ref подключён после маунта', () => {
    const container = document.createElement('div');
    const btn = document.createElement('button');
    mockMetrics(btn, { width: 200 });
    container.appendChild(btn);

    const { result } = renderHook(() => useActionBarWidth(true));
    expect(result.current.requiredWidth).toBeUndefined();

    act(() => {
      result.current.ref(container);
    });
    expect(result.current.requiredWidth).toBe(208);
  });

  it('включает compact при нехватке ширины и возвращает полную ширину при расширении (#1539)', () => {
    const ro = mockResizeObserver();
    try {
      const container = document.createElement('div');
      container.style.paddingLeft = '20px';
      container.style.paddingRight = '20px';
      Object.defineProperty(container, 'offsetWidth', { value: 400, configurable: true });
      Object.defineProperty(container, 'clientWidth', { value: 200, configurable: true });
      const btn = document.createElement('button');
      btn.setAttribute('data-action-primary', '');
      mockMetrics(btn, { width: 150 });
      container.appendChild(btn);

      const { result } = renderHook(() => useActionBarWidth(true));
      act(() => {
        result.current.ref(container);
      });
      // padding 40 + кнопка 150 + запас 8 = 198 < 200 → полный режим.
      expect(result.current.requiredWidth).toBe(198);
      expect(result.current.compact).toBe(false);
      expect(result.current.primaryMinWidth).toBe(198);

      const secondary = document.createElement('button');
      secondary.setAttribute('aria-label', 'Второе действие');
      mockMetrics(secondary, { width: 80 });
      container.appendChild(secondary);
      Object.defineProperty(container, 'clientWidth', { value: 180, configurable: true });
      ro.trigger();
      expect(result.current.compact).toBe(true);
      expect(result.current.compactWidth).toBe(278);

      // Расширили обратно — полный режим возвращается.
      Object.defineProperty(container, 'clientWidth', { value: 400, configurable: true });
      ro.trigger();
      expect(result.current.compact).toBe(false);
    } finally {
      ro.restore();
    }
  });

  it('пересчитывает порог выхода из compact при смене набора кнопок (#1539)', () => {
    const ro = mockResizeObserver();
    try {
      const container = document.createElement('div');
      container.style.paddingLeft = '20px';
      container.style.paddingRight = '20px';
      Object.defineProperty(container, 'clientWidth', { value: 200, configurable: true });
      const primary = document.createElement('button');
      primary.setAttribute('data-action-primary', '');
      primary.setAttribute('aria-label', 'Длинное действие');
      mockMetrics(primary, { width: 200 });
      const secondary = document.createElement('button');
      secondary.setAttribute('aria-label', 'Второе действие');
      mockMetrics(secondary, { width: 80 });
      container.append(primary, secondary);

      const { result } = renderHook(() => useActionBarWidth(true));
      act(() => {
        result.current.ref(container);
      });
      // 40 + 200 + 80 + 8 = 328 > 200
      expect(result.current.compact).toBe(true);

      // Кнопки сменились на одну короткую: 40 + 60 + 8 = 108 <= 200.
      act(() => {
        primary.setAttribute('aria-label', 'Короткое действие');
        mockMetrics(primary, { width: 60 });
        container.removeChild(secondary);
      });
      ro.trigger();
      expect(result.current.compact).toBe(false);
      expect(result.current.requiredWidth).toBe(108);
    } finally {
      ro.restore();
    }
  });
});
