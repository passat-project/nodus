// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useElementWidthBelow } from './use-element-width.js';

/** Заглушка `ResizeObserver`, позволяющая вручную дернуть замер ширины. */
const observers = vi.hoisted(() => ({
  callbacks: [] as ResizeObserverCallback[],
}));

class ResizeObserverStub {
  constructor(callback: ResizeObserverCallback) {
    observers.callbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

function Probe({ threshold }: { threshold: number }) {
  const { ref, below } = useElementWidthBelow<HTMLDivElement>(threshold);
  return <div ref={ref} data-testid="box" data-below={String(below)} />;
}

function setWidth(el: HTMLElement, width: number) {
  Object.defineProperty(el, 'clientWidth', { value: width, configurable: true });
}

function triggerResize() {
  act(() => {
    for (const callback of observers.callbacks) {
      callback([], {} as ResizeObserver);
    }
  });
}

afterEach(() => {
  cleanup();
  observers.callbacks = [];
  vi.unstubAllGlobals();
});

describe('useElementWidthBelow (#1869, #1870)', () => {
  it('реагирует на ширину контейнера через ResizeObserver и игнорирует нулевой замер jsdom', () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    render(<Probe threshold={960} />);
    const box = screen.getByTestId('box');
    expect(box.dataset.below).toBe('false');

    setWidth(box, 400);
    triggerResize();
    expect(box.dataset.below).toBe('true');

    setWidth(box, 1200);
    triggerResize();
    expect(box.dataset.below).toBe('false');

    setWidth(box, 0);
    triggerResize();
    expect(box.dataset.below).toBe('false');
  });
});
