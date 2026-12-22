// @vitest-environment jsdom
import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';

import { FEED_HOLD_MS, useProjectFeedScroll } from './use-project-feed-scroll.js';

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
    setScrollTop: (v: number) => {
      scrollTop = v;
    },
    setCardBottom: (v: number) => {
      cardBottom = v;
    },
    setScrollHeight: (v: number) => {
      scrollHeight = v;
    },
  };
}

function setupHook(dom: ReturnType<typeof makeDom>) {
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
  const hook = renderHook(
    ({
      activeCardId,
      pagesCount = 1,
      cardsLength = 1,
    }: {
      activeCardId: string | null;
      pagesCount?: number;
      cardsLength?: number;
    }) => {
      const viewportRef = useRef<HTMLDivElement | null>(dom.vp);
      const contentRef = useRef<HTMLDivElement | null>(dom.content);
      return useProjectFeedScroll({
        projectId: 'p-1',
        activeCardId,
        cardsLength,
        isLoading: false,
        pagesCount,
        viewportRef,
        contentRef,
      });
    },
    {
      initialProps: { activeCardId: null } as {
        activeCardId: string | null;
        pagesCount?: number;
        cardsLength?: number;
      },
    },
  );
  return { ...hook, fireRo: () => roCallback?.() };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('useProjectFeedScroll (#1761)', () => {
  it('удерживает нижнюю кромку карточки при росте высоты и пересчитывает приклейку после FEED_HOLD_MS', () => {
    vi.useFakeTimers();
    const dom = makeDom();
    const { rerender, fireRo } = setupHook(dom);

    expect(dom.getScrollTop()).toBe(1200);
    rerender({ activeCardId: 'card-1' });
    dom.setScrollHeight(1600);
    dom.setCardBottom(810);
    fireEvent.scroll(dom.vp);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(1340);

    // После окончания удержания приклейка пересчитана (у дна) — RO держит дно 1800.
    act(() => {
      vi.advanceTimersByTime(FEED_HOLD_MS);
    });
    dom.setScrollHeight(1800);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(1800);
  });

  it('снимает удержание при колесе, клавише прокрутки (кроме input) и pointerdown на вьюпорте', () => {
    vi.useFakeTimers();
    const dom = makeDom();
    const { rerender, fireRo } = setupHook(dom);

    rerender({ activeCardId: 'card-1' });
    // Клавиша внутри input не срывает удержание.
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    dom.setCardBottom(700);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(1230);

    // Клавиша вне input срывает удержание (читатель скроллит вверх, не у дна).
    dom.setScrollTop(200);
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    dom.setCardBottom(900);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(200);

    // pointerdown на вьюпорте также снимает удержание.
    rerender({ activeCardId: null });
    fireEvent.pointerDown(dom.vp);
    dom.setCardBottom(1000);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(200);

    // wheel снимает удержание.
    rerender({ activeCardId: 'card-1' });
    fireEvent.wheel(dom.vp);
    dom.setCardBottom(1100);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(200);
  });

  it('безопасно останавливается при удалении карточки или откреплении viewport', () => {
    vi.useFakeTimers();
    const dom = makeDom();
    const { rerender, fireRo } = setupHook(dom);

    rerender({ activeCardId: 'card-1' });
    dom.card.remove();
    dom.setScrollHeight(1600);
    act(() => fireRo());
    // Не прыгает к дну 1600 при пропаже удерживаемой карточки.
    expect(dom.getScrollTop()).toBe(1200);

    // Откреплённый viewport не получает записей в scrollTop.
    dom.vp.remove();
    dom.setScrollHeight(2000);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(1200);
  });

  it('компенсирует догрузку старых страниц, отменяет таймер hold и поддерживает detachForJump', () => {
    vi.useFakeTimers();
    const dom = makeDom();
    const { result, rerender, fireRo } = setupHook(dom);

    rerender({ activeCardId: 'card-1' });
    act(() => result.current.beginLoadOlder());
    // Истечение прежнего таймера hold не должно возвращать приклейку к дну.
    act(() => {
      vi.advanceTimersByTime(FEED_HOLD_MS + 10);
    });
    dom.setScrollTop(100);
    dom.setScrollHeight(1700);
    rerender({ activeCardId: 'card-1', pagesCount: 2, cardsLength: 2 });
    expect(dom.getScrollTop()).toBe(600);

    // Если страниц не прибавилось — ожидание снимается.
    act(() => result.current.beginLoadOlder());
    act(() => result.current.finishLoadOlderIfUnchanged(2));
    act(() => fireRo());

    // detachForJump(targetId) пропускает захват hold для той же цели, но не залипает при неизменном activeCardId.
    act(() => result.current.detachForJump('card-1'));
    rerender({ activeCardId: 'card-1', pagesCount: 2, cardsLength: 2 });
    dom.setCardBottom(950);
    dom.setScrollHeight(2200);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(600);

    // Если карточка уже открыта, флаг пропуска не ставится и не ломает следующее удержание.
    dom.setCardBottom(600);
    act(() => result.current.detachForJump('card-1'));
    rerender({ activeCardId: null, pagesCount: 2, cardsLength: 2 });
    dom.setCardBottom(640);
    act(() => fireRo());
    expect(dom.getScrollTop()).toBe(640);
  });
});
