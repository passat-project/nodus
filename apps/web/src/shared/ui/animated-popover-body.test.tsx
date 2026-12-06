// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnimatedPopoverBody } from './animated-popover-body.js';

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('AnimatedPopoverBody (#1259, #1264)', () => {
  it('измеряет offsetHeight/scrollHeight (без искажения от zoom-in-95) и включает fade-in только после смены viewKey', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    // Имитируем scale(0.95): getBoundingClientRect меньше на 5%, а offsetHeight/scrollHeight дают реальную высоту.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      height: 114,
      width: 266,
      top: 0,
      left: 0,
      bottom: 114,
      right: 266,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const offsetSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(120);

    const { rerender } = render(
      <AnimatedPopoverBody viewKey="root">
        <div>Корень</div>
      </AnimatedPopoverBody>,
    );
    expect(screen.getByText('Корень')).toBeTruthy();

    act(() => {
      for (const cb of rafCallbacks) cb(16);
    });

    // После первого открытия transition-[height] уже включён, но повторного fade-in на 2-м кадре нет.
    const rootContent = screen.getByText('Корень').parentElement;
    expect(rootContent?.parentElement?.style.height).toBe('120px');
    expect(rootContent?.parentElement?.className).toContain('transition-[height]');
    expect(rootContent?.className).not.toContain('fade-in-0');

    // Смена шага включает спокойный fade-in без slide-in вбок.
    offsetSpy.mockReturnValue(180);
    scrollSpy.mockReturnValue(180);
    rerender(
      <AnimatedPopoverBody viewKey="period">
        <div>Период</div>
      </AnimatedPopoverBody>,
    );
    const periodContent = screen.getByText('Период').parentElement;
    expect(periodContent?.className).toContain('fade-in-0');
    expect(periodContent?.className).not.toContain('slide-in');
    expect(periodContent?.parentElement?.style.height).toBe('180px');

    // Возврат обратно на root также сохраняет плавный fade-in.
    offsetSpy.mockReturnValue(120);
    scrollSpy.mockReturnValue(120);
    rerender(
      <AnimatedPopoverBody viewKey="root">
        <div>Корень</div>
      </AnimatedPopoverBody>,
    );
    expect(screen.getByText('Корень').parentElement?.className).toContain('fade-in-0');
  });
});
