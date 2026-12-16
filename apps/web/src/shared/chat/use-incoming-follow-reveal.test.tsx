// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  markUserInteraction,
  resetAttentionForTests,
  setShellFocused,
} from '../attention/attention-store.js';
import { useIncomingFollow, type FollowItem } from './use-incoming-follow.js';

const ME = 'me';
const OTHER = 'other';

function item(id: string, authorId = OTHER): FollowItem {
  return { id, author: { id: authorId } };
}

function Probe({
  items,
  viewport,
  unreadAnchorId = null,
  onRevealUnreadAnchor,
}: {
  items: FollowItem[];
  viewport: HTMLElement;
  unreadAnchorId?: string | null;
  onRevealUnreadAnchor?: (messageId: string, onReady: (row: HTMLElement | null) => void) => void;
}) {
  useIncomingFollow({
    scope: 'conversation:c1',
    items,
    meId: ME,
    viewportRef: { current: viewport },
    enabled: true,
    backgroundFollow: true,
    unreadAnchorId,
    onRevealUnreadAnchor,
  });
  return null;
}

beforeEach(() => {
  resetAttentionForTests({ focused: false, lastInputAt: 0 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useIncomingFollow — защита reveal и разворота из 0×0 (#1611)', () => {
  it('ветка reveal не отбрасывает scrollTop назад к чужой старой плашке и двигает ленту только вперёд', async () => {
    const viewport = document.createElement('div');
    let scrollTop = 2500;
    const scrollHeight = 4000;
    const clientHeight = 500;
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
      ({ top: 0, bottom: 500, height: 500, left: 0, right: 400, width: 400 }) as DOMRect;

    // В DOM осталась старая статичная плашка для давно пройденного m5 (contentTop = 300).
    const staleDivider = document.createElement('div');
    staleDivider.setAttribute('data-divider-for', 'm5');
    staleDivider.getBoundingClientRect = () =>
      ({
        top: 300 - scrollTop,
        bottom: 331 - scrollTop,
        height: 31,
        left: 0,
        right: 400,
        width: 400,
      }) as DOMRect;
    viewport.appendChild(staleDivider);

    // Новая строка m50 вытеснена за окно, её contentTop = 2000 (выше текущего scrollTop = 2500).
    const row50 = document.createElement('div');
    row50.setAttribute('data-message-id', 'm50');
    row50.getBoundingClientRect = () =>
      ({
        top: 2000 - scrollTop,
        bottom: 2040 - scrollTop,
        height: 40,
        left: 0,
        right: 400,
        width: 400,
      }) as DOMRect;

    const reveal = vi.fn((_id: string, onReady: (row: HTMLElement | null) => void) => {
      onReady(row50);
    });

    // Пользователь был у низа (scrollTop=3500, scrollHeight=4000), затем пришло m50.
    scrollTop = 3500;
    const { rerender } = render(
      <Probe
        items={[item('m1')]}
        viewport={viewport}
        unreadAnchorId="m50"
        onRevealUnreadAnchor={reveal}
      />,
    );

    scrollTop = 2500;
    act(() => {
      rerender(
        <Probe
          items={[item('m1'), item('m50')]}
          viewport={viewport}
          unreadAnchorId="m50"
          onRevealUnreadAnchor={reveal}
        />,
      );
    });
    await Promise.resolve();
    expect(reveal).toHaveBeenCalledWith('m50', expect.any(Function));
    // Ни старая плашка m5 (top=204), ни target < scrollTop не отбросили ленту назад!
    expect(scrollTop).toBe(2500);
  });

  it('разворот из 0×0 после markUserInteraction: отложенный reveal не отменяется ранним сбросом bgFollowActive', async () => {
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

      const rowNew = document.createElement('div');
      rowNew.setAttribute('data-message-id', 'm2');
      rowNew.getBoundingClientRect = () =>
        ({
          top: 1050 - scrollTop,
          bottom: 1090 - scrollTop,
          height: 40,
          left: 0,
          right: 400,
          width: 400,
        }) as DOMRect;

      const reveal = vi.fn((_id: string, onReady: (row: HTMLElement | null) => void) => {
        onReady(rowNew);
      });

      const { rerender } = render(
        <Probe
          items={[item('m1')]}
          viewport={viewport}
          unreadAnchorId="m2"
          onRevealUnreadAnchor={reveal}
        />,
      );

      // Свернули окно в 0×0.
      clientHeight = 0;
      act(() => {
        roCallback?.([], {} as ResizeObserver);
      });

      // Пришла большая пачка (6000 px), якорь m2 вне DOM.
      scrollHeight = 6000;
      act(() => {
        rerender(
          <Probe
            items={[item('m1'), item('m2')]}
            viewport={viewport}
            unreadAnchorId="m2"
            onRevealUnreadAnchor={reveal}
          />,
        );
      });

      // Клик по попапу: isUserActive() стал true ДО того, как окно развернулось (clientHeight всё ещё 0).
      resetAttentionForTests({ focused: true });
      act(() => {
        setShellFocused(true);
        markUserInteraction();
      });

      // Окно развернулось → ResizeObserver запускает отложенную дотяжку, и reveal НЕ отменяется!
      clientHeight = 500;
      act(() => {
        roCallback?.([], {} as ResizeObserver);
      });
      await Promise.resolve();

      expect(reveal).toHaveBeenCalledWith('m2', expect.any(Function));
      // contentTop(m2) = 1050, contextMargin(500) = 96 → scrollTop = 954.
      expect(scrollTop).toBe(1050 - 96);
    } finally {
      globalThis.ResizeObserver = origRO;
    }
  });
});
