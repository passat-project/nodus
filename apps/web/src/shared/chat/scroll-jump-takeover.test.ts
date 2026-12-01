// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import { scrollMessageIntoView } from './scroll-jump.js';
import {
  CONTAINER_RECT,
  frameClock,
  liveStub,
  makeContainer,
  makeElement,
} from './scroll-jump.fixture.js';

// Перелёт и доводка — программная прокрутка; читатель, взявший её, важнее
// (scroll-owner.ts), и на контейнере один писатель. Стенд: контейнер без
// раскладки, строка цели появляется позже окна ленты.
describe('перелёт и доводка уступают читателю и друг другу (#1134)', () => {
  const farFeed = (scrollTop = 0): HTMLElement =>
    makeContainer({ rect: CONTAINER_RECT, scrollTop, scrollHeight: 30000, clientHeight: 600 });

  /** Доводка ждёт строку цели, которая появится на 30 px ниже верха. */
  function waitingSettle() {
    const container = farFeed();
    let node: HTMLElement | null = null;
    const h = frameClock();
    container.scrollTo = vi.fn();
    scrollMessageIntoView(() => node, container, { align: 'start' });
    h.flush(16);
    const show = (): void => {
      node = makeElement();
      liveStub(node, container, 930, 80);
    };
    return { container, h, show };
  }

  it('доводка: читатель взял бегунок полосы — лента не возвращается к цели', () => {
    const { container, h, show } = waitingSettle();
    container.dispatchEvent(new Event('pointerdown')); // бегунок и полоса — события самого контейнера
    container.scrollTop = 900;
    show();
    for (let i = 0; i < 5; i += 1) h.flush(16);
    expect(container.scrollTop).toBe(900);
    h.restore();
  });

  it('доводка: нажатие на строку ленты — доводка уступает', () => {
    const { container, h, show } = waitingSettle();
    const row = makeElement();
    container.append(row);
    row.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    container.scrollTop = 900;
    show();
    h.flush(16);
    expect(container.scrollTop).toBe(900);
    h.restore();
  });

  it('доводка: клавиши прокрутки — лента читателя; прочая клавиша доводку не прерывает', () => {
    const taken = waitingSettle();
    taken.container.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    taken.container.scrollTop = 900;
    taken.show();
    taken.h.flush(16);
    expect(taken.container.scrollTop).toBe(900);
    taken.h.restore();

    const kept = waitingSettle();
    kept.container.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    kept.show();
    kept.h.flush(16);
    expect(kept.container.scrollTop).toBe(930);
    kept.h.restore();
  });

  it('перелёт: нажатие в ленте — замер там, где едет, onDone молчит', () => {
    const container = farFeed();
    const onDone = vi.fn();
    const h = frameClock();
    scrollMessageIntoView(() => null, container, {
      align: 'start',
      behavior: 'smooth',
      flight: () => 8000,
      onDone,
    });
    h.flush(50);
    const midway = container.scrollTop;
    container.dispatchEvent(new Event('pointerdown'));
    for (let i = 0; i < 20; i += 1) h.flush(50);
    expect(midway).toBeGreaterThan(0);
    expect(container.scrollTop).toBe(midway);
    expect(onDone).not.toHaveBeenCalled();
    h.restore();
  });

  it('новый перелёт останавливает прежний: путь второго — без кадра на старой цели', () => {
    const container = farFeed();
    const h = frameClock();
    scrollMessageIntoView(() => null, container, {
      align: 'start',
      behavior: 'smooth',
      flight: () => 8000,
    });
    h.flush(50);
    scrollMessageIntoView(() => null, container, {
      align: 'start',
      behavior: 'smooth',
      flight: () => 2400,
    });
    const seen: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      h.flush(50);
      seen.push(container.scrollTop);
    }
    expect(seen.at(-1)).toBe(2400);
    expect(Math.max(...seen)).toBeLessThanOrEqual(2400);
    h.restore();
  });

  it('новый перелёт снимает прежнюю доводку — она не уводит ленту на старую цель', () => {
    const container = farFeed();
    let first: HTMLElement | null = null;
    const h = frameClock();
    container.scrollTo = vi.fn();
    scrollMessageIntoView(() => first, container, { align: 'start' }); // лента ждёт строку старой цели
    h.flush(16);
    scrollMessageIntoView(() => null, container, {
      align: 'start',
      behavior: 'smooth',
      flight: () => 2400,
    });
    first = makeElement();
    liveStub(first, container, 100, 80);
    for (let i = 0; i < 30; i += 1) h.flush(50);
    expect(container.scrollTop).toBe(2400);
    h.restore();
  });

  it('контейнеры независимы: перелёт окна трэда не сбивает доводку ленты', () => {
    const feed = farFeed();
    const thread = farFeed();
    let node: HTMLElement | null = null;
    const h = frameClock();
    feed.scrollTo = vi.fn();
    scrollMessageIntoView(() => node, feed, { align: 'start' });
    scrollMessageIntoView(() => null, thread, {
      align: 'start',
      behavior: 'smooth',
      flight: () => 2400,
    });
    node = makeElement();
    liveStub(node, feed, 1200, 80);
    for (let i = 0; i < 12; i += 1) h.flush(50);
    expect(thread.scrollTop).toBe(2400);
    expect(feed.scrollTop).toBe(1200);
    h.restore();
  });

  it('у конца ленты доводке нечего править: входящее сообщение не отклеивает ленту от низа', () => {
    const container = farFeed();
    const last = makeElement();
    liveStub(last, container, 29900, 80); // последняя строка: низ на 29 980 из 30 000
    const h = frameClock();
    container.scrollTo = vi.fn();
    scrollMessageIntoView(() => last, container, { align: 'center' });
    h.flush(16);
    h.flush(16); // посадка у низа (кламп) — доводка гаснет
    expect(container.scrollTop).toBe(29400);
    // Входящее сообщение в 400 px: читатель был у низа, лента следует за ним.
    Object.defineProperty(container, 'scrollHeight', { value: 30400, configurable: true });
    container.scrollTop = 29800;
    for (let i = 0; i < 6; i += 1) h.flush(16);
    expect(container.scrollTop).toBe(29800);
    h.restore();
  });
});
