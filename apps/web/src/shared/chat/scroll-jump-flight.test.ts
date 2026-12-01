// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import { scrollMessageIntoView } from './scroll-jump.js';
import {
  CONTAINER_RECT,
  liveStub,
  makeContainer,
  makeElement,
  rect,
} from './scroll-jump.fixture.js';

describe('scrollMessageIntoView — перелёт через окно ленты (#1134)', () => {
  /** Кадры и часы — вручную. */
  function clock() {
    let now = 0;
    let frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const perf = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const flush = (ms: number) => {
      now += ms;
      const batch = frames;
      frames = [];
      for (const cb of batch) cb(now);
    };
    return {
      flush,
      restore: () => {
        raf.mockRestore();
        perf.mockRestore();
      },
    };
  }
  const farFeed = (scrollTop = 0): HTMLElement =>
    makeContainer({ rect: CONTAINER_RECT, scrollTop, scrollHeight: 30000, clientHeight: 600 });

  it('строки нет в DOM: ведёт таблица окна, окно следует каждый кадр, у цели — onDone', () => {
    const container = farFeed();
    let node: HTMLElement | null = null; // цель вне окна ленты
    const flight = vi.fn(() => 1452);
    const afterScroll = vi.fn();
    const onDone = vi.fn();
    const h = clock();
    scrollMessageIntoView(() => node, container, {
      align: 'start',
      margin: 48,
      behavior: 'smooth',
      flight,
      afterScroll,
      onDone,
    });
    h.flush(50);
    // Перелёт стартовал (не замер на полпути и не телепорт), окно ведомо.
    expect(container.scrollTop).toBeGreaterThan(0);
    expect(container.scrollTop).toBeLessThan(1452);
    expect(afterScroll).toHaveBeenCalled();
    expect(flight).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    // Окно смонтировало строку у цели — живая геометрия берёт своё.
    node = makeElement();
    liveStub(node, container, 1500, 80);
    for (let i = 0; i < 20; i += 1) h.flush(50);
    expect(container.scrollTop).toBe(1452);
    expect(onDone).toHaveBeenCalledTimes(1);
    h.restore();
  });

  it('строки нет и в ленте (flight → null) — полёт не стартует', () => {
    const container = farFeed(300);
    const onDone = vi.fn();
    const h = clock();
    scrollMessageIntoView(() => null, container, {
      align: 'center',
      behavior: 'smooth',
      flight: () => null,
      onDone,
    });
    h.flush(50);
    expect(container.scrollTop).toBe(300);
    expect(onDone).not.toHaveBeenCalled();
    h.restore();
  });

  it('перелёт прерван колесом — замер там, где едет, onDone молчит', () => {
    const container = farFeed();
    const onDone = vi.fn();
    const h = clock();
    scrollMessageIntoView(() => null, container, {
      align: 'start',
      behavior: 'smooth',
      flight: () => 8000,
      onDone,
    });
    h.flush(50);
    const midway = container.scrollTop;
    container.dispatchEvent(new Event('wheel'));
    for (let i = 0; i < 20; i += 1) h.flush(50);
    expect(midway).toBeGreaterThan(0);
    expect(container.scrollTop).toBe(midway);
    expect(onDone).not.toHaveBeenCalled();
    h.restore();
  });

  it('этап по таблице кончился, строки цели всё нет: окно дотягивается до её блока, остаток — новый этап', () => {
    // Таблица окна оценочная: в пути окно измеряло блоки, и цель «уплыла» на
    // 700 px дальше. Без дотяжки перелёт останавливался за краем экрана.
    const container = farFeed();
    let node: HTMLElement | null = null;
    const mount = vi.fn(() => {
      node = makeElement();
      liveStub(node, container, 3100 + 48, 80);
    });
    const onDone = vi.fn();
    const h = clock();
    scrollMessageIntoView(() => node, container, {
      align: 'start',
      margin: 48,
      behavior: 'smooth',
      flight: () => 2400,
      mount,
      onDone,
    });
    for (let i = 0; i < 7; i += 1) h.flush(50); // этап по таблице (320 мс)
    expect(container.scrollTop).toBe(2400);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    for (let i = 0; i < 7; i += 1) h.flush(50); // остаток — по живой строке
    expect(container.scrollTop).toBe(3100);
    expect(onDone).toHaveBeenCalledTimes(1);
    h.restore();
  });

  it('строки цели нет и после дотяжки — перелёт не крутится вечно', () => {
    const container = farFeed();
    const mount = vi.fn();
    const onDone = vi.fn();
    const h = clock();
    scrollMessageIntoView(() => null, container, {
      align: 'start',
      behavior: 'smooth',
      flight: () => 2400,
      mount,
      onDone,
    });
    for (let i = 0; i < 30; i += 1) h.flush(50);
    expect(container.scrollTop).toBe(2400);
    expect(mount.mock.calls.length).toBeLessThanOrEqual(3);
    expect(onDone).toHaveBeenCalledTimes(1);
    h.restore();
  });

  it('доводка ждёт строку цели несколько кадров (окно монтирует её на кадр позже) и правит по ней', () => {
    const container = farFeed();
    let node: HTMLElement | null = null;
    const afterScroll = vi.fn();
    const h = clock();
    container.scrollTo = vi.fn();
    scrollMessageIntoView(() => node, container, { align: 'start', afterScroll });
    h.flush(16);
    h.flush(16);
    h.flush(16); // строки нет три кадра — доводка не гаснет
    node = makeElement();
    vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(rect(30, 110) as unknown as DOMRect);
    h.flush(16);
    expect(container.scrollTop).toBe(30);
    expect(afterScroll).toHaveBeenCalled();
    h.restore();
  });

  it('строки цели нет и не будет — доводка гаснет, а не живёт вечно', () => {
    const container = farFeed();
    const afterScroll = vi.fn();
    const h = clock();
    container.scrollTo = vi.fn();
    scrollMessageIntoView(() => null, container, { align: 'start', afterScroll });
    expect(afterScroll).toHaveBeenCalledTimes(1); // сам автоскролл
    const scheduled = vi.mocked(requestAnimationFrame).mock.calls.length;
    for (let i = 0; i < 12; i += 1) h.flush(16);
    // Доводка ничего неправленного не писала и кадров больше не просит.
    expect(afterScroll).toHaveBeenCalledTimes(1);
    expect(vi.mocked(requestAnimationFrame).mock.calls.length).toBeLessThan(scheduled + 10);
    h.restore();
  });
});
