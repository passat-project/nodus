// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ScrollEndResponder } from './scroll-end-responder.js';
import { useScrollEndStore } from './scroll-end-store.js';
import type { FeedWindowApi } from './use-feed-window.js';

const scrollToEndMock = vi.fn();
const fastJumpToEndMock = vi.fn();

vi.mock('@nodus/ui/components/message-scroller', () => ({
  useMessageScroller: () => ({ scrollToEnd: scrollToEndMock }),
}));

vi.mock('./scroll-jump.js', () => ({
  fastJumpToEnd: (...args: unknown[]) => fastJumpToEndMock(...args),
}));

/** Хост `ScrollEndResponder` с реальным DOM-контейнером. */
function Host({ scope, feedWindow }: { scope: string; feedWindow?: FeedWindowApi | null }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={viewportRef}>
      <ScrollEndResponder scope={scope} viewportRef={viewportRef} feedWindow={feedWindow} />
    </div>
  );
}

/** Минимальная заглушка `FeedWindowApi` для проверки ветки с окном. */
const fakeWindow = {
  isTailMounted: () => true,
  revealTail: vi.fn(),
  reveal: vi.fn(),
  scrollTarget: vi.fn(),
  afterScroll: vi.fn(),
} as unknown as FeedWindowApi;

describe('ScrollEndResponder', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    scrollToEndMock.mockReset();
    fastJumpToEndMock.mockReset();
    useScrollEndStore.setState({ requests: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('при наличии viewport и feedWindow делегирует перелёт в fastJumpToEnd с поведением запроса', () => {
    render(<Host scope="conv-1" feedWindow={fakeWindow} />);
    // На первом маунте запрос не вызывается.
    expect(fastJumpToEndMock).not.toHaveBeenCalled();

    act(() => {
      useScrollEndStore.getState().request('conv-1', 'auto');
    });
    act(() => {
      vi.runAllTimers();
    });

    expect(fastJumpToEndMock).toHaveBeenCalledTimes(1);
    expect(fastJumpToEndMock.mock.calls[0]?.[1]).toBe(fakeWindow);
    expect(fastJumpToEndMock.mock.calls[0]?.[2]).toBe('auto');
    expect(scrollToEndMock).not.toHaveBeenCalled();
  });

  it('без feedWindow падает на штатный scrollToEnd примитива', () => {
    render(<Host scope="conv-2" feedWindow={null} />);
    act(() => {
      useScrollEndStore.getState().request('conv-2', 'smooth');
    });
    act(() => {
      vi.runAllTimers();
    });

    expect(scrollToEndMock).toHaveBeenCalledTimes(1);
    expect(scrollToEndMock).toHaveBeenCalledWith({ behavior: 'smooth' });
    expect(fastJumpToEndMock).not.toHaveBeenCalled();
  });
});
