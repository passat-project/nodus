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

function makeFakeRO() {
  let cb: ResizeObserverCallback | null = null;
  const orig = globalThis.ResizeObserver;
  class FakeRO {
    constructor(callback: ResizeObserverCallback) {
      cb = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
  return {
    fire: () => cb?.([], {} as ResizeObserver),
    restore: () => {
      globalThis.ResizeObserver = orig;
    },
  };
}

function makeViewport(initial: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const state = { ...initial };
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollHeight', { get: () => state.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { get: () => state.clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollTop', {
    get: () => state.scrollTop,
    set: (v: number) => {
      state.scrollTop = v;
    },
    configurable: true,
  });
  el.getBoundingClientRect = () =>
    ({
      top: 0,
      bottom: state.clientHeight,
      height: state.clientHeight,
      left: 0,
      right: 400,
      width: 400,
    }) as DOMRect;
  return { el, state };
}

beforeEach(() => {
  resetAttentionForTests({ focused: true, shellFocused: false, lastInputAt: 0 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useIncomingFollow — защита reveal, matchingLiveDivider и разворота из 0×0 (#1611)', () => {
  it('ветка reveal игнорирует чужую старую плашку (m5) и двигает ленту к новому якорю m50 строго вперёд', async () => {
    const { el: viewport, state } = makeViewport({
      scrollHeight: 4000,
      clientHeight: 500,
      scrollTop: 3500,
    });

    // В DOM осталась старая статичная плашка от давно пройденного m5 (contentTop = 300).
    const staleDivider = document.createElement('div');
    staleDivider.setAttribute('data-divider-for', 'm5');
    staleDivider.getBoundingClientRect = () =>
      ({
        top: 300 - state.scrollTop,
        bottom: 331 - state.scrollTop,
        height: 31,
        left: 0,
        right: 400,
        width: 400,
      }) as DOMRect;
    viewport.appendChild(staleDivider);

    // Новая строка m50 ниже текущего scrollTop = 2500 (contentTop = 3000):
    // если бы код схватил чужую плашку m5, scrollTop остался бы 2500 (или откатился к 204).
    const row50 = document.createElement('div');
    row50.setAttribute('data-message-id', 'm50');
    row50.getBoundingClientRect = () =>
      ({
        top: 3000 - state.scrollTop,
        bottom: 3040 - state.scrollTop,
        height: 40,
        left: 0,
        right: 400,
        width: 400,
      }) as DOMRect;

    const reveal = vi.fn((_id: string, onReady: (row: HTMLElement | null) => void) => {
      onReady(row50);
    });

    const { rerender } = render(
      <Probe
        items={[item('m1')]}
        viewport={viewport}
        unreadAnchorId="m50"
        onRevealUnreadAnchor={reveal}
      />,
    );

    state.scrollTop = 2500;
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
    // Взяли живую строку m50 (3000 - contextMargin 96 = 2904), а не чужую плашку m5.
    expect(state.scrollTop).toBe(3000 - 96);
  });

  it('разворот из 0×0 после markUserInteraction (через живой subscribeAttention): отложенный reveal не отменяется', async () => {
    const ro = makeFakeRO();
    try {
      const { el: viewport, state } = makeViewport({
        scrollHeight: 1000,
        clientHeight: 500,
        scrollTop: 500,
      });
      const rowNew = document.createElement('div');
      rowNew.setAttribute('data-message-id', 'm2');
      rowNew.getBoundingClientRect = () =>
        ({
          top: 1050 - state.scrollTop,
          bottom: 1090 - state.scrollTop,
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

      state.clientHeight = 0;
      act(() => ro.fire());

      state.scrollHeight = 6000;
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

      // Клик по попапу при clientHeight === 0: subscribeAttention реально срабатывает,
      // но сохраняет флаги отложенной дотяжки для ResizeObserver.
      act(() => {
        setShellFocused(true);
        markUserInteraction();
      });

      state.clientHeight = 500;
      act(() => ro.fire());
      await Promise.resolve();

      expect(reveal).toHaveBeenCalledWith('m2', expect.any(Function));
      expect(state.scrollTop).toBe(1050 - 96);
    } finally {
      ro.restore();
    }
  });

  it('клик по попапу при уже восстановленном clientHeight > 0: запланированный в subscribeAttention reveal не отменяется', async () => {
    const ro = makeFakeRO();
    try {
      const { el: viewport, state } = makeViewport({
        scrollHeight: 1000,
        clientHeight: 500,
        scrollTop: 500,
      });
      const rowNew = document.createElement('div');
      rowNew.setAttribute('data-message-id', 'm2');
      rowNew.getBoundingClientRect = () =>
        ({
          top: 1050 - state.scrollTop,
          bottom: 1090 - state.scrollTop,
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

      // Свернули в 0×0 и накопили пачку → pendingBgCatchupRef = true.
      state.clientHeight = 0;
      act(() => ro.fire());
      state.scrollHeight = 6000;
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

      // Геометрия окна уже восстановилась (clientHeight = 500), но ResizeObserver ещё не пришёл;
      // клик по попапу будит subscribeAttention с isWindowAttentive() && isUserActive().
      state.clientHeight = 500;
      act(() => {
        setShellFocused(true);
        markUserInteraction();
      });
      await Promise.resolve();

      expect(reveal).toHaveBeenCalledWith('m2', expect.any(Function));
      expect(state.scrollTop).toBe(1050 - 96);
    } finally {
      ro.restore();
    }
  });
});
