// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { ChannelView } from './channel-view.js';

vi.mock('./thread-feed.js', () => ({ ThreadFeed: () => <div data-testid="feed" /> }));
vi.mock('./thread-pane.js', () => ({ ThreadPane: () => <div data-testid="thread" /> }));

/** jsdom не считает layout: ширина контейнера подменяется, чтобы канал был
 *  в широком режиме «лента + окно треда» и перегородка отрендерилась. */
class ResizeObserverStub {
  constructor(private readonly cb: ResizeObserverCallback) {}
  observe(target: Element) {
    this.cb([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ChannelView: перегородка окна треда (#1366)', () => {
  it('хит-зона начинается на границе и не нависает над лентой', () => {
    render(
      <ChannelView
        conversationId="c-1"
        threadRootId="root-1"
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
      />,
    );

    const handle = screen.getByRole('separator', { name: ui.common.resizePanel });
    // Правый край ленты — её скроллбар: ручка живёт справа от линии, в окне
    // треда, а не в отрицательном отступе поверх ленты.
    expect(handle.className).toContain('left-0');
    expect(handle.className).not.toContain('-left');
    expect(handle.className).not.toContain('translate-x');
  });
});
