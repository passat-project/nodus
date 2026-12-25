// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EDGE_DELAY_MS } from '../../lib/board/edge-scroll.js';
import { BoardScroller } from './board-scroller.js';

/**
 * Регрессионные unit-тесты наведения курсора прямо на кликабельную кнопку-стрелку
 * `EdgeHints` (сиблинг с `pointer-events-auto` поверх скролл-контейнера, #1883).
 */

const frames: FrameRequestCallback[] = [];
let now = 0;

/** Прокручивает заданное число кадров `requestAnimationFrame` с шагом 16 мс. */
function flushFrames(count: number) {
  act(() => {
    for (let i = 0; i < count; i++) {
      now += 16;
      const queue = frames.splice(0);
      queue.forEach((cb) => cb(now));
    }
  });
}

/** Монтирует `BoardScroller` с подменённой геометрией (окно 1000 px, контент 3000 px). */
function mountScroller() {
  const view = render(
    <BoardScroller>
      <section style={{ width: 240 }}>Контент</section>
    </BoardScroller>,
  );
  const el = view.container.querySelector<HTMLDivElement>('[data-board-scroller]')!;
  let left = 0;
  const clamp = (v: number) => Math.max(0, Math.min(2000, v));
  Object.defineProperties(el, {
    clientWidth: { configurable: true, value: 1000 },
    scrollWidth: { configurable: true, value: 3000 },
    scrollLeft: {
      configurable: true,
      get: () => left,
      set: (v: number) => {
        left = clamp(v);
      },
    },
    getBoundingClientRect: {
      configurable: true,
      value: () => ({ left: 0, right: 1000, top: 0, bottom: 600, width: 1000, height: 600 }),
    },
    scrollBy: {
      configurable: true,
      value: ({ left: dx = 0 }: ScrollToOptions) => {
        left = clamp(left + dx);
      },
    },
  });
  fireEvent.scroll(el);
  const rightBtn = view.container.querySelector<HTMLButtonElement>(
    '[data-edge-hint="right"] button',
  )!;
  return { el, rightBtn };
}

/** Отправляет событие `pointermove` мышью в точку `clientX`. */
const move = (target: Element, clientX: number) =>
  fireEvent.pointerMove(target, { clientX, buttons: 0, pointerType: 'mouse' });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => frames.splice(0));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
  frames.splice(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EdgeHints — hover-скролл на кликабельной кнопке-стрелке (#1883)', () => {
  it('переход курсора с контейнера на кнопку-стрелку запускает и держит плавный скролл, а уход наружу останавливает', () => {
    const { el, rightBtn } = mountScroller();

    move(el, 980);
    fireEvent.pointerLeave(el, { relatedTarget: rightBtn });
    fireEvent.pointerEnter(rightBtn, { clientX: 980, buttons: 0, pointerType: 'mouse' });
    move(rightBtn, 984);

    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS);
    });
    flushFrames(10);
    const travelled = el.scrollLeft;
    expect(travelled).toBeGreaterThan(0);

    // Возврат курсора с кнопки обратно в скролл-контейнер не сбрасывает прокрутку.
    fireEvent.pointerLeave(rightBtn, { relatedTarget: el });
    flushFrames(5);
    expect(el.scrollLeft).toBeGreaterThan(travelled);

    // Уход с кнопки наружу за пределы скроллера немедленно глушит rAF.
    move(rightBtn, 984);
    const beforeExit = el.scrollLeft;
    fireEvent.pointerLeave(rightBtn, { relatedTarget: document.body });
    flushFrames(10);
    expect(el.scrollLeft).toBe(beforeExit);
  });

  it('прямой вход курсора снаружи сразу на кнопку-стрелку запускает hover-скролл', () => {
    const { el, rightBtn } = mountScroller();
    fireEvent.pointerEnter(rightBtn, { clientX: 982, buttons: 0, pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS);
    });
    flushFrames(10);
    expect(el.scrollLeft).toBeGreaterThan(0);
  });

  it('после клика по стрелке короткая пауза не даёт микро-сдвигу перебить плавный scrollBy, а затем hover снова работает', () => {
    const { el, rightBtn } = mountScroller();
    fireEvent.pointerDown(rightBtn, { clientX: 980, pointerType: 'mouse' });
    fireEvent.click(rightBtn);
    expect(el.scrollLeft).toBe(750);

    move(rightBtn, 982);
    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS);
    });
    flushFrames(10);
    expect(el.scrollLeft).toBe(750);

    now += 400;
    move(rightBtn, 985);
    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS);
    });
    flushFrames(10);
    expect(el.scrollLeft).toBeGreaterThan(750);
  });

  it('переход курсора на кнопку [data-edge-hint] чужого скроллера останавливает текущий hover-скролл', () => {
    const { el } = mountScroller();
    const foreignHint = document.createElement('div');
    foreignHint.setAttribute('data-edge-hint', 'right');
    document.body.appendChild(foreignHint);
    try {
      move(el, 980);
      act(() => {
        vi.advanceTimersByTime(EDGE_DELAY_MS);
      });
      flushFrames(6);
      const beforeLeave = el.scrollLeft;
      expect(beforeLeave).toBeGreaterThan(0);

      fireEvent.pointerLeave(el, { relatedTarget: foreignHint });
      flushFrames(10);
      expect(el.scrollLeft).toBe(beforeLeave);
    } finally {
      foreignHint.remove();
    }
  });
});
