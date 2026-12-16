// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  markUserInteraction,
  resetAttentionForTests,
  setShellFocused,
} from '../attention/attention-store.js';
import { useScrollEndStore } from './scroll-end-store.js';
import { useIncomingFollow, type FollowItem } from './use-incoming-follow.js';

function item(id: string, authorId = 'them'): FollowItem {
  return { id, author: { id: authorId } };
}

function Probe({
  items,
  viewport,
  backgroundFollow,
  unreadAnchorId,
  onAfterBackgroundScroll,
  onRevealUnreadAnchor,
}: {
  items: FollowItem[];
  viewport: HTMLElement;
  backgroundFollow?: boolean;
  unreadAnchorId?: string | null;
  onAfterBackgroundScroll?: () => void;
  onRevealUnreadAnchor?: (messageId: string, onReady: (row: HTMLElement | null) => void) => void;
}) {
  useIncomingFollow({
    scope: 'conversation:c1',
    items,
    meId: 'me',
    viewportRef: { current: viewport },
    enabled: true,
    backgroundFollow,
    unreadAnchorId,
    onAfterBackgroundScroll,
    onRevealUnreadAnchor,
  });
  return null;
}

describe('useIncomingFollow — защита фонового автоскролла (#1569)', () => {
  beforeEach(() => {
    resetAttentionForTests({ focused: false });
  });

  afterEach(() => {
    cleanup();
  });

  it('без opt-in backgroundFollow не прокручивает ленту в фоне (защита ThreadPane)', () => {
    const viewport = document.createElement('div');
    let scrollHeight = 1000;
    let scrollTop = 500;
    Object.defineProperty(viewport, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });

    const { rerender } = render(<Probe items={[item('m1')]} viewport={viewport} />);
    scrollHeight = 1400;
    act(() => {
      rerender(<Probe items={[item('m1'), item('m2')]} viewport={viewport} />);
    });
    expect(scrollTop).toBe(500);
  });

  it('если unreadAnchorId вытеснен из DOM (виртуализация), не прыгает в низ — вызывает onRevealUnreadAnchor', async () => {
    const viewport = document.createElement('div');
    let scrollHeight = 1000;
    let scrollTop = 500;
    Object.defineProperty(viewport, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 500, height: 500, left: 0, right: 400, width: 400 }) as DOMRect;

    const reveal = vi.fn((_id: string, onReady: (row: HTMLElement | null) => void) => {
      const row = document.createElement('div');
      row.setAttribute('data-message-id', 'm2');
      row.getBoundingClientRect = () =>
        ({
          top: 1200 - scrollTop,
          bottom: 1240 - scrollTop,
          height: 40,
          left: 0,
          right: 400,
          width: 400,
        }) as DOMRect;
      viewport.appendChild(row);
      onReady(row);
    });

    const { rerender } = render(
      <Probe
        items={[item('m1')]}
        viewport={viewport}
        backgroundFollow
        unreadAnchorId="m2"
        onRevealUnreadAnchor={reveal}
      />,
    );

    scrollHeight = 6000;
    act(() => {
      rerender(
        <Probe
          items={[item('m1'), item('m2'), item('m3'), item('m4')]}
          viewport={viewport}
          backgroundFollow
          unreadAnchorId="m2"
          onRevealUnreadAnchor={reveal}
        />,
      );
    });
    // До microtask не прыгнули в самый низ (5500).
    expect(scrollTop).toBe(500);
    await Promise.resolve();
    expect(reveal).toHaveBeenCalledWith('m2', expect.any(Function));
    expect(scrollTop).toBe(1200 - 96);
  });

  it('в фоне с backgroundFollow=true: короткая пачка до низа, длинная — до плашки с контекстом сверху (microtask afterScroll)', async () => {
    const viewport = document.createElement('div');
    let scrollHeight = 1000;
    let scrollTop = 500;
    Object.defineProperty(viewport, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 500, height: 500, left: 0, right: 400, width: 400 }) as DOMRect;

    const divider = document.createElement('div');
    divider.setAttribute('data-divider-for', 'm2');
    divider.getBoundingClientRect = () =>
      ({
        top: 1000 - scrollTop,
        bottom: 1024 - scrollTop,
        height: 24,
        left: 0,
        right: 400,
        width: 400,
      }) as DOMRect;
    viewport.appendChild(divider);

    const spy = vi.fn();
    const unsub = useScrollEndStore.subscribe((s) => {
      if (s.requests['conversation:c1']) spy();
    });
    const afterScroll = vi.fn();
    const { rerender } = render(
      <Probe
        items={[item('m1')]}
        viewport={viewport}
        backgroundFollow
        onAfterBackgroundScroll={afterScroll}
      />,
    );

    scrollHeight = 1120;
    act(() => {
      rerender(
        <Probe
          items={[item('m1'), item('m2')]}
          viewport={viewport}
          backgroundFollow
          onAfterBackgroundScroll={afterScroll}
        />,
      );
    });
    expect(spy).not.toHaveBeenCalled();
    expect(scrollTop).toBe(620);
    expect(afterScroll).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(afterScroll).toHaveBeenCalledTimes(1);

    scrollHeight = 6120;
    act(() => {
      rerender(
        <Probe
          items={[item('m1'), item('m2'), item('m3')]}
          viewport={viewport}
          backgroundFollow
          onAfterBackgroundScroll={afterScroll}
        />,
      );
    });
    expect(scrollTop).toBe(1000 - 96);
    unsub();
  });

  it('свёрнутое окно (clientHeight=0) + markUserInteraction до разворота: сохраняет отложенную дотяжку для ResizeObserver (#1611)', () => {
    const origRO = globalThis.ResizeObserver;
    let roCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    try {
      resetAttentionForTests({ focused: true, shellFocused: false, lastInputAt: 0 });
      const viewport = document.createElement('div');
      let scrollHeight = 1000;
      let clientHeight = 500;
      let scrollTop = 500;
      Object.defineProperty(viewport, 'scrollHeight', {
        get: () => scrollHeight,
        configurable: true,
      });
      Object.defineProperty(viewport, 'clientHeight', {
        get: () => clientHeight,
        configurable: true,
      });
      Object.defineProperty(viewport, 'scrollTop', {
        get: () => scrollTop,
        set: (v: number) => {
          scrollTop = v;
        },
        configurable: true,
      });
      viewport.getBoundingClientRect = () =>
        ({
          top: 0,
          bottom: clientHeight,
          height: clientHeight,
          left: 0,
          right: 400,
          width: 400,
        }) as DOMRect;

      const { rerender } = render(
        <Probe items={[item('m1')]} viewport={viewport} backgroundFollow />,
      );

      // Пользователь был у низа (scrollTop=500, clientHeight=500), затем свернул окно в 0×0.
      clientHeight = 0;
      act(() => {
        roCallback?.([], {} as ResizeObserver);
      });

      // Пока окно свёрнуто (clientHeight = 0), пришло сообщение → дотяжка откладывается.
      scrollHeight = 1120;
      act(() => {
        rerender(<Probe items={[item('m1'), item('m2')]} viewport={viewport} backgroundFollow />);
      });
      expect(scrollTop).toBe(500);

      // Клик по попапу будит живой subscribeAttention ещё до разворота окна (clientHeight = 0).
      act(() => {
        setShellFocused(true);
        markUserInteraction();
      });
      expect(scrollTop).toBe(500);

      // Окно разворачивается (0 → 600) — ResizeObserver дотягивает ленту до дна (520).
      clientHeight = 600;
      act(() => {
        roCallback?.([], {} as ResizeObserver);
      });
      expect(scrollTop).toBe(520);
    } finally {
      globalThis.ResizeObserver = origRO;
    }
  });
});
