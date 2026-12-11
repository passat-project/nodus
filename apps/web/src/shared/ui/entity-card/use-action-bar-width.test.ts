// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { measureActionBarWidth, useActionBarWidth } from './use-action-bar-width.js';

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

describe('useActionBarWidth — хук', () => {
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
});
