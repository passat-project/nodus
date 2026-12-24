// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useElementFits } from './use-element-fits.js';

let observerCallback: ResizeObserverCallback | null = null;
class ResizeObserverStub {
  constructor(cb: ResizeObserverCallback) {
    observerCallback = cb;
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function fireResize(width: number) {
  act(() => {
    observerCallback?.(
      [
        {
          borderBoxSize: [{ inlineSize: width, blockSize: 900 }],
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    );
  });
}

describe('useElementFits', () => {
  afterEach(() => {
    observerCallback = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('возвращает булев порог и не перерисовывает компонент внутри того же диапазона', () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    let renders = 0;
    function Probe() {
      renders += 1;
      const ref = useRef<HTMLDivElement>(null);
      const fits = useElementFits(ref, (width) => width >= 1000);
      return (
        <div ref={ref} data-testid="fits">
          {String(fits)}
        </div>
      );
    }
    render(<Probe />);
    expect(screen.getByTestId('fits').textContent).toBe('true');
    const before = renders;

    fireResize(1300);
    expect(screen.getByTestId('fits').textContent).toBe('true');
    expect(renders).toBe(before);

    fireResize(500);
    expect(screen.getByTestId('fits').textContent).toBe('false');
    expect(renders).toBeGreaterThan(before);

    offset.mockRestore();
  });
});
