// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnimatedPopoverBody } from './animated-popover-body.js';

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('AnimatedPopoverBody (#1259)', () => {
  it('измеряет высоту содержимого и включает плавный transition-[height] + fade-in без сдвигов вбок', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      height: 120,
      width: 280,
      top: 0,
      left: 0,
      bottom: 120,
      right: 280,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const { rerender } = render(
      <AnimatedPopoverBody viewKey="root">
        <div>Корень</div>
      </AnimatedPopoverBody>,
    );
    expect(screen.getByText('Корень')).toBeTruthy();

    act(() => {
      for (const cb of rafCallbacks) cb(16);
    });

    rerender(
      <AnimatedPopoverBody viewKey="period">
        <div>Период</div>
      </AnimatedPopoverBody>,
    );
    const content = screen.getByText('Период').parentElement;
    expect(content?.className).toContain('fade-in-0');
    expect(content?.className).not.toContain('slide-in');
    expect(content?.parentElement?.style.height).toBe('120px');
    expect(content?.parentElement?.className).toContain('transition-[height]');
  });
});
