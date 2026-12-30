// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  STRUCTURE_VIRTUAL_THRESHOLD,
  computeVirtualWindowRange,
  findFirstIndexEndingAfter,
  useStructureVirtualWindow,
  type VirtualWindowItem,
} from './use-structure-virtual-window.js';

function buildOffsets(heights: number[]): Float64Array {
  const arr = new Float64Array(heights.length + 1);
  let total = 0;
  for (let i = 0; i < heights.length; i += 1) {
    arr[i] = total;
    total += heights[i]!;
  }
  arr[heights.length] = total;
  return arr;
}

afterEach(cleanup);

describe('useStructureVirtualWindow: расчёт окна и виртуализация (#2053)', () => {
  it('findFirstIndexEndingAfter и computeVirtualWindowRange находят точное окно с overscan', () => {
    const offsets = buildOffsets(Array.from({ length: 1000 }, () => 50));
    expect(findFirstIndexEndingAfter(offsets, 1000, 0)).toBe(0);
    expect(findFirstIndexEndingAfter(offsets, 1000, 2500)).toBe(50);
    expect(findFirstIndexEndingAfter(offsets, 1000, 49999)).toBe(999);

    const top = computeVirtualWindowRange(offsets, 1000, 0, 500, 10);
    expect(top).toEqual({ startIndex: 0, endIndex: 21 });

    const mid = computeVirtualWindowRange(offsets, 1000, 25000, 500, 10);
    expect(mid).toEqual({ startIndex: 490, endIndex: 521 });

    const empty = computeVirtualWindowRange(new Float64Array(1), 0, 0, 500, 10);
    expect(empty).toEqual({ startIndex: 0, endIndex: 0 });
  });

  it('до порога STRUCTURE_VIRTUAL_THRESHOLD строки рендерятся напрямую без спейсеров', () => {
    const items: VirtualWindowItem[] = Array.from(
      { length: STRUCTURE_VIRTUAL_THRESHOLD },
      (_, i) => ({ key: `t:${i}`, estimateHeight: 48 }),
    );
    const { result } = renderHook(() => {
      const ref = useRef<HTMLDivElement | null>(null);
      return useStructureVirtualWindow({ scrollRef: ref, items, enabled: true });
    });

    expect(result.current.virtualized).toBe(false);
    expect(result.current.startIndex).toBe(0);
    expect(result.current.endIndex).toBe(STRUCTURE_VIRTUAL_THRESHOLD);
    expect(result.current.topSpacerPx).toBe(0);
    expect(result.current.bottomSpacerPx).toBe(0);
  });

  it('на 5 000 строках монтирует только видимое окно, реагирует на скролл и удерживает pinnedKeys', async () => {
    const items: VirtualWindowItem[] = Array.from({ length: 5000 }, (_, i) => ({
      key: `t:${i}`,
      estimateHeight: 48,
    }));
    const pinned = new Set(['t:4999']);

    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      const win = useStructureVirtualWindow({
        scrollRef: ref,
        items,
        enabled: true,
        overscan: 5,
        pinnedKeys: pinned,
      });
      return (
        <div ref={ref} data-testid="scroller" style={{ height: 480, overflow: 'auto' }}>
          <span data-testid="meta">
            {`${win.virtualized}:${win.startIndex}:${win.endIndex}:${win.topSpacerPx}:${win.bottomSpacerPx}:${win.pinnedIndices.join(',')}`}
          </span>
        </div>
      );
    }

    const { getByTestId } = render(<Harness />);
    const scroller = getByTestId('scroller');
    Object.defineProperty(scroller, 'clientHeight', { value: 480, configurable: true });

    // В начальном положении смонтирован только верхний срез, а `t:4999` удерживается в pinnedIndices.
    const initial = getByTestId('meta').textContent!;
    expect(initial.startsWith('true:0:')).toBe(true);
    expect(initial.endsWith(':4999')).toBe(true);
    const [, , endStr] = initial.split(':');
    expect(Number(endStr)).toBeLessThan(40);

    // Прокручиваем в середину списка (строка ~2500).
    Object.defineProperty(scroller, 'scrollTop', { value: 2500 * 48, configurable: true });
    act(() => {
      fireEvent.scroll(scroller);
    });

    await waitFor(() => {
      const after = getByTestId('meta').textContent!;
      const [virt, startS, endS, topS, bottomS] = after.split(':');
      expect(virt).toBe('true');
      expect(Number(startS)).toBeGreaterThan(2480);
      expect(Number(endS)).toBeLessThan(2530);
      expect(Number(topS)).toBeGreaterThan(100000);
      expect(Number(bottomS)).toBeGreaterThan(100000);
    });
  });

  it('в режиме measureVariableHeights (wrapText) обновляет высоты через ResizeObserver, держит стабильные ref и чистит ссылки', async () => {
    const callbacks: ResizeObserverCallback[] = [];
    const observed = new Set<Element>();
    const OrigRO = globalThis.ResizeObserver;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe(el: Element) {
        observed.add(el);
      }
      unobserve(el: Element) {
        observed.delete(el);
      }
      disconnect() {
        observed.clear();
      }
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    try {
      const items: VirtualWindowItem[] = Array.from({ length: 120 }, (_, i) => ({
        key: `t:${i}`,
        estimateHeight: 48,
      }));
      let capturedRefA: ((el: HTMLElement | null) => void) | undefined;
      let capturedRefB: ((el: HTMLElement | null) => void) | undefined;

      function Harness({ tick }: { tick: number }) {
        const ref = useRef<HTMLDivElement>(null);
        const win = useStructureVirtualWindow({
          scrollRef: ref,
          items,
          enabled: true,
          overscan: 2,
          measureVariableHeights: true,
        });
        if (tick === 0) capturedRefA = win.getRowRef?.('t:0');
        if (tick === 1) capturedRefB = win.getRowRef?.('t:0');
        return (
          <div ref={ref} data-testid="wrap-scroller">
            <span data-testid="top">{win.topSpacerPx}</span>
            {items.slice(win.startIndex, win.endIndex).map((it) => (
              <div key={it.key} data-row-key={it.key} ref={win.getRowRef?.(it.key)} />
            ))}
          </div>
        );
      }

      const { getByTestId, container, rerender, unmount } = render(<Harness tick={0} />);
      rerender(<Harness tick={1} />);
      // Ref-коллбэк стабилен между рендерами (не провоцирует thrashing ResizeObserver).
      expect(capturedRefA).toBe(capturedRefB);

      const firstRow = container.querySelector('[data-row-key="t:0"]') as HTMLElement;
      expect(firstRow).not.toBeNull();

      // Прокручиваем ниже `t:0` и замеряем строку `t:0` высотой 98px (+50px к оценке 48px):
      // тогда topSpacerPx % 48 становится строго равен 2 (без замера всегда кратен 48).
      const scroller = getByTestId('wrap-scroller');
      Object.defineProperty(scroller, 'clientHeight', { value: 240, configurable: true });
      Object.defineProperty(scroller, 'scrollTop', { value: 48 * 10, configurable: true });
      act(() => {
        for (const cb of callbacks) {
          cb(
            [
              {
                target: firstRow,
                borderBoxSize: [{ blockSize: 98, inlineSize: 300 }],
                contentRect: { height: 98 },
              } as unknown as ResizeObserverEntry,
            ],
            {} as ResizeObserver,
          );
        }
        fireEvent.scroll(scroller);
      });

      await waitFor(() => {
        const top = Number(getByTestId('top').textContent);
        expect(top).toBeGreaterThan(0);
        expect(top % 48).toBe(2);
      });

      unmount();
      expect(observed.size).toBe(0);
    } finally {
      globalThis.ResizeObserver = OrigRO;
    }
  });
});
