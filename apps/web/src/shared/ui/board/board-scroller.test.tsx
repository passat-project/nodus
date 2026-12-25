// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EDGE_DELAY_MS } from '../../lib/board/edge-scroll.js';
import { BoardScroller, EdgeHints } from './board-scroller.js';

/**
 * Навигация широкой доски (#366) на синтетической геометрии: видимая
 * область 1000px (x 0..1000), контент 3000px. jsdom не считает layout —
 * габариты и scrollLeft скроллера подменяются на экземпляре.
 */

const frames: FrameRequestCallback[] = [];
let now = 0;

function flushFrames(count: number) {
  act(() => {
    for (let i = 0; i < count; i++) {
      now += 16;
      const queue = frames.splice(0);
      queue.forEach((cb) => cb(now));
    }
  });
}

function mount() {
  const view = render(
    <BoardScroller>
      <section style={{ width: 240 }}>
        <header>
          <button type="button">⋯</button>
        </header>
        <button type="button">Карточка</button>
      </section>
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
    setPointerCapture: { configurable: true, value: vi.fn() },
    releasePointerCapture: { configurable: true, value: vi.fn() },
    scrollBy: {
      configurable: true,
      value: ({ left: dx = 0 }: ScrollToOptions) => {
        left = clamp(left + dx);
      },
    },
  });
  Object.defineProperty(el.firstElementChild!, 'offsetWidth', { configurable: true, value: 240 });
  // Флаги зон пересчитываются по scroll — после подмены геометрии.
  fireEvent.scroll(el);
  const hint = (side: string) => view.container.querySelector(`[data-edge-hint="${side}"]`)!;
  return { el, leftHint: hint('left'), rightHint: hint('right') };
}

const move = (target: Element, clientX: number, buttons = 0) =>
  fireEvent.pointerMove(target, { clientX, buttons, pointerType: 'mouse' });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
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

describe('BoardScroller — прокрутка у края', () => {
  it('зона видна только в сторону, куда есть место', () => {
    const { leftHint, rightHint } = mount();
    expect(leftHint.className).toContain('opacity-0');
    expect(rightHint.className).toContain('opacity-100');
  });

  it('у правого края доска едет после паузы и стоит, когда курсор ушёл', () => {
    const { el } = mount();
    move(el, 995);
    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS - 1);
    });
    flushFrames(3);
    expect(el.scrollLeft).toBe(0);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    flushFrames(10);
    const travelled = el.scrollLeft;
    expect(travelled).toBeGreaterThan(0);
    move(el, 500);
    flushFrames(10);
    expect(el.scrollLeft).toBe(travelled);
  });

  it('у конца доски зона гаснет и прокрутка останавливается', () => {
    const { el, rightHint } = mount();
    el.scrollLeft = 1990;
    move(el, 999);
    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS);
    });
    flushFrames(60);
    expect(el.scrollLeft).toBe(2000);
    fireEvent.scroll(el);
    expect(rightHint.className).toContain('opacity-0');
    expect(frames).toHaveLength(0);
  });

  it('наведение на контрол шапки колонки у края доску не листает', () => {
    const { el } = mount();
    move(el.querySelector('header button')!, 995);
    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS);
    });
    flushFrames(10);
    expect(el.scrollLeft).toBe(0);
  });
});

describe('EdgeHints — закреплённая колонка (#1006)', () => {
  it('левая стрелка стоит на правом краю закреплённой колонки, правая — у края', () => {
    const view = render(
      <EdgeHints room={{ left: true, right: true }} hot={null} insetLeft={450} />,
    );
    const left = view.container.querySelector<HTMLElement>('[data-edge-hint="left"]')!;
    const right = view.container.querySelector<HTMLElement>('[data-edge-hint="right"]')!;
    expect(left.style.left).toBe('450px');
    expect(right.style.left).toBe('');
  });

  it('без отступа левая стрелка у левого края — прежнее поведение', () => {
    const view = render(<EdgeHints room={{ left: true, right: true }} hot={null} />);
    const left = view.container.querySelector<HTMLElement>('[data-edge-hint="left"]')!;
    expect(left.style.left).toBe('');
    expect(left.className).toContain('left-0');
  });
});

describe('BoardScroller — системное «уменьшить движение» (#1035)', () => {
  it('не гасит плавную прокрутку у края: пауза, кадры, движение', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { el } = mount();
    move(el, 995);
    act(() => {
      vi.advanceTimersByTime(EDGE_DELAY_MS);
    });
    flushFrames(10);
    expect(el.scrollLeft).toBeGreaterThan(0);
    move(el, 500);
    const travelled = el.scrollLeft;
    flushFrames(10);
    expect(el.scrollLeft).toBe(travelled);
  });
});

describe('BoardScroller — drag-to-pan', () => {
  it('фон тянется зажатой кнопкой мыши', () => {
    const { el } = mount();
    fireEvent.pointerDown(el, { button: 0, clientX: 500, pointerType: 'mouse' });
    move(el, 498, 1);
    expect(el.scrollLeft).toBe(0);
    move(el, 400, 1);
    expect(el.scrollLeft).toBe(100);
    fireEvent.pointerUp(el, { pointerType: 'mouse' });
    move(el, 300);
    expect(el.scrollLeft).toBe(100);
  });

  it('с карточки pan не начинается — её тянет dnd-kit', () => {
    const { el } = mount();
    const card = el.querySelector('section > button')!;
    fireEvent.pointerDown(card, { button: 0, clientX: 500, pointerType: 'mouse' });
    move(card, 300, 1);
    expect(el.scrollLeft).toBe(0);
  });
});

describe('BoardScroller и EdgeHints — Shift+wheel, клик по стрелкам и тени (#1836)', () => {
  it('Shift + колесо мыши переводит deltaY в горизонтальный скролл, обычное колесо не трогает', () => {
    const { el } = mount();
    const plainWheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    el.dispatchEvent(plainWheel);
    expect(el.scrollLeft).toBe(0);
    expect(plainWheel.defaultPrevented).toBe(false);

    const shiftWheel = new WheelEvent('wheel', {
      deltaY: 180,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(shiftWheel);
    expect(shiftWheel.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(180);

    // Если браузер уже преобразовал жест в deltaX, не дублируем прокрутку.
    const nativeHorizontal = new WheelEvent('wheel', {
      deltaX: 90,
      deltaY: 0,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(nativeHorizontal);
    expect(nativeHorizontal.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(180);
  });

  it('клик по кнопке-стрелке EdgeHints плавно листает на ~75% ширины', () => {
    const { el, rightHint } = mount();
    const rightBtn = rightHint.querySelector('button')!;
    fireEvent.pointerDown(rightBtn, { clientX: 980, pointerType: 'mouse' });
    fireEvent.click(rightBtn);
    expect(el.scrollLeft).toBe(750);
  });

  it('тени прокрутки учитывают insetLeft и видны по сторонам переполнения', () => {
    const view = render(
      <EdgeHints room={{ left: true, right: true }} hot={null} show={false} insetLeft={320} />,
    );
    const leftShadow = view.container.querySelector<HTMLElement>('[data-scroll-shadow="left"]')!;
    const rightShadow = view.container.querySelector<HTMLElement>('[data-scroll-shadow="right"]')!;
    expect(leftShadow.style.left).toBe('320px');
    expect(leftShadow.className).toContain('opacity-100');
    expect(rightShadow.className).toContain('opacity-100');
  });

  it('ResizeObserver на внутреннем листе мгновенно обновляет флаги room без ручного скролла', () => {
    let observedCallback: (() => void) | null = null;
    const observedTargets: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observedCallback = cb;
        }
        observe(target: Element) {
          observedTargets.push(target);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const view = render(
      <BoardScroller>
        <div data-testid="inner-sheet">Контент</div>
      </BoardScroller>,
    );
    const el = view.container.querySelector<HTMLDivElement>('[data-board-scroller]')!;
    let currentScrollWidth = 1000;
    Object.defineProperties(el, {
      clientWidth: { configurable: true, value: 1000 },
      scrollWidth: { configurable: true, get: () => currentScrollWidth },
    });
    // Наблюдаются и контейнер, и его внутренний лист (`firstElementChild`).
    expect(observedTargets).toContain(el);
    expect(observedTargets).toContain(el.firstElementChild);

    currentScrollWidth = 1600;
    act(() => {
      observedCallback?.();
    });
    const rightHint = view.container.querySelector('[data-edge-hint="right"]')!;
    expect(rightHint.className).toContain('opacity-100');
  });
});
