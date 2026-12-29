// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useElementWidth, useElementWidthBelow } from './use-element-width.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Компонент карточки: сначала скелетон (элемента нет), после «загрузки» —
 *  измеряемая строка. Регрессия: хук вешался один раз до появления узла и
 *  навсегда возвращал 0 — solver сворачивал вторую область на широкой карточке. */
function Probe() {
  const rowRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);
  const width = useElementWidth(rowRef);
  return (
    <div>
      <button type="button" onClick={() => setLoaded(true)}>
        load
      </button>
      <span data-testid="width">{width}</span>
      {loaded ? <div id="row" ref={rowRef} /> : null}
    </div>
  );
}

describe('useElementWidth', () => {
  it('подхватывает элемент, появившийся после первого маунта', async () => {
    // FLIP-анимация: rect масштабирован (320), layout-ширина — полная (640).
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width: 320 } as DOMRect);
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(640);
    render(<Probe />);
    expect(screen.getByTestId('width').textContent).toBe('0');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'load' }));
    });

    expect(screen.getByTestId('width').textContent).toBe('640');
    rect.mockRestore();
    offset.mockRestore();
  });
});

function BelowProbe({ threshold }: { threshold: number }) {
  const { ref, below } = useElementWidthBelow<HTMLDivElement>(threshold);
  return <div ref={ref} data-testid="below-box" data-below={String(below)} />;
}

describe('useElementWidthBelow (#1869, #1870)', () => {
  it('сравнивает layout-ширину контейнера с порогом и реагирует на смену порога', () => {
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
    const { rerender } = render(<BelowProbe threshold={960} />);
    expect(screen.getByTestId('below-box').dataset.below).toBe('true');

    rerender(<BelowProbe threshold={300} />);
    expect(screen.getByTestId('below-box').dataset.below).toBe('false');

    rerender(<BelowProbe threshold={401} />);
    expect(screen.getByTestId('below-box').dataset.below).toBe('true');

    offset.mockRestore();
  });

  it('возвращает false при нулевой ширине на первом маунте (jsdom/SSR)', () => {
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(0);
    render(<BelowProbe threshold={960} />);
    expect(screen.getByTestId('below-box').dataset.below).toBe('false');
    offset.mockRestore();
  });

  it('не перерисовывает компонент на каждый кадр ширины в одной стороне порога (#1957)', () => {
    let roCallback: ResizeObserverCallback | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          roCallback = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    let width = 400;
    const offset = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockImplementation(() => width);
    let renders = 0;
    function CountingProbe() {
      renders += 1;
      const { ref, below } = useElementWidthBelow<HTMLDivElement>(960);
      return <div ref={ref} data-testid="below-box" data-below={String(below)} />;
    }
    render(<CountingProbe />);
    expect(screen.getByTestId('below-box').dataset.below).toBe('true');
    const rendersAtStart = renders;

    const emit = (next: number) => {
      width = next;
      act(() => {
        roCallback?.(
          [{ borderBoxSize: [{ inlineSize: next }] } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
    };
    // Кадры плавного изменения ширины в одной стороне порога — без ре-рендеров.
    emit(380);
    emit(420);
    emit(450);
    expect(renders).toBe(rendersAtStart);
    expect(screen.getByTestId('below-box').dataset.below).toBe('true');

    emit(1000);
    expect(screen.getByTestId('below-box').dataset.below).toBe('false');
    expect(renders).toBe(rendersAtStart + 1);

    emit(900);
    expect(screen.getByTestId('below-box').dataset.below).toBe('true');
    expect(renders).toBe(rendersAtStart + 2);
    offset.mockRestore();
  });
});
