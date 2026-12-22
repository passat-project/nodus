// @vitest-environment jsdom
import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';

import { STRIP_HOLD_MS } from '../../../../shared/chat/use-thread-strip-hold.js';
import { useProjectFeedScroll } from './use-project-feed-scroll.js';

/** Настраивает пару viewport + content + карточку с управляемыми координатами. */
function makeDom() {
  const vp = document.createElement('div');
  const content = document.createElement('div');
  const card = document.createElement('div');
  card.setAttribute('data-feed-card-id', 'card-1');
  content.appendChild(card);
  vp.appendChild(content);
  document.body.appendChild(vp);

  let cardBottom = 670;
  let scrollTop = 500;
  let scrollHeight = 1200;
  const clientHeight = 700;

  Object.defineProperty(vp, 'clientHeight', { get: () => clientHeight, configurable: true });
  Object.defineProperty(vp, 'scrollHeight', { get: () => scrollHeight, configurable: true });
  Object.defineProperty(vp, 'scrollTop', {
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = v;
    },
    configurable: true,
  });
  vp.getBoundingClientRect = () =>
    ({
      top: 0,
      bottom: clientHeight,
      left: 0,
      right: 600,
      width: 600,
      height: clientHeight,
    }) as DOMRect;
  card.getBoundingClientRect = () =>
    ({
      top: cardBottom - 160,
      bottom: cardBottom,
      left: 0,
      right: 560,
      width: 560,
      height: 160,
    }) as DOMRect;

  return {
    vp,
    content,
    card,
    getScrollTop: () => scrollTop,
    setCardBottom: (v: number) => {
      cardBottom = v;
    },
    setScrollHeight: (v: number) => {
      scrollHeight = v;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('useProjectFeedScroll (#1761)', () => {
  it('удерживает нижнюю кромку карточки при росте высоты во время открытия панели «ОБСУЖДЕНИЕ»', () => {
    vi.useFakeTimers();
    let roCallback: (() => void) | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          roCallback = cb;
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const dom = makeDom();

    const { rerender } = renderHook(
      ({ activeCardId }: { activeCardId: string | null }) => {
        const viewportRef = useRef<HTMLDivElement | null>(dom.vp);
        const contentRef = useRef<HTMLDivElement | null>(dom.content);
        return useProjectFeedScroll({
          projectId: 'p-1',
          activeCardId,
          cardsLength: 1,
          isLoading: false,
          pagesCount: 1,
          viewportRef,
          contentRef,
        });
      },
      { initialProps: { activeCardId: null as string | null } },
    );

    // После первичного рендера лента приклеена к низу (scrollHeight = 1200).
    expect(dom.getScrollTop()).toBe(1200);
    // Открываем панель «ОБСУЖДЕНИЕ» на нижней карточке.
    rerender({ activeCardId: 'card-1' });
    // Карточка выросла на +140px вниз во время сужения ленты, браузер стрельнул scroll.
    dom.setScrollHeight(1600);
    dom.setCardBottom(810);
    fireEvent.scroll(dom.vp);
    act(() => {
      roCallback?.();
    });
    // Ожидаем точную компенсацию scrollTop (+140px), чтобы кнопка «Обсудить» осталась на месте.
    expect(dom.getScrollTop()).toBe(1340);

    // После окончания удержания приклейка к дну пересчитана (пользователь у низа) — RO держит дно 1800.
    act(() => {
      vi.advanceTimersByTime(STRIP_HOLD_MS + 120);
    });
    dom.setScrollHeight(1800);
    dom.setCardBottom(850);
    act(() => {
      roCallback?.();
    });
    expect(dom.getScrollTop()).toBe(1800);
  });

  it('снимает удержание мгновенно при колесе мыши пользователя', () => {
    vi.useFakeTimers();
    let roCallback: (() => void) | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          roCallback = cb;
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const dom = makeDom();
    const { rerender } = renderHook(
      ({ activeCardId }: { activeCardId: string | null }) => {
        const viewportRef = useRef<HTMLDivElement | null>(dom.vp);
        const contentRef = useRef<HTMLDivElement | null>(dom.content);
        return useProjectFeedScroll({
          projectId: 'p-1',
          activeCardId,
          cardsLength: 1,
          isLoading: false,
          pagesCount: 1,
          viewportRef,
          contentRef,
        });
      },
      { initialProps: { activeCardId: null as string | null } },
    );

    // На старте лента приклеена к scrollHeight = 1200.
    expect(dom.getScrollTop()).toBe(1200);
    rerender({ activeCardId: 'card-1' });
    fireEvent.wheel(dom.vp);
    dom.setCardBottom(900);
    act(() => {
      roCallback?.();
    });
    expect(dom.getScrollTop()).toBe(1200);
  });
});
