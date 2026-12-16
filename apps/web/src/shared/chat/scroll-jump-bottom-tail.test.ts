// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fastJumpToMessage, scrollMessageIntoView } from './scroll-jump.js';
import { CONTAINER_RECT, liveStub, makeContainer, makeElement } from './scroll-jump.fixture.js';
import { resolveUnreadAnchorScroll } from './unread-scroll-margin.js';

/** Управление rAF и часами `performance.now` для детерминированных прогонов доводки (#1611). */
function makeFrameHarness() {
  let now = 0;
  let nextId = 1;
  const queue = new Map<number, FrameRequestCallback>();
  const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
    queue.delete(id);
  });
  return {
    /** Прогнать один кадр rAF (+16 мс). */
    step(ms = 16) {
      now += ms;
      const batch = [...queue.entries()];
      queue.clear();
      for (const [, cb] of batch) cb(now);
    },
    /** Прогнать кадры до исчерпания (максимум `limit` кадров). */
    drain(limit = 60) {
      for (let i = 0; i < limit && queue.size > 0; i += 1) this.step(16);
    },
    restore() {
      nowSpy.mockRestore();
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('scroll-jump: докрутка нижнего хвоста и живая доводка якоря (#1611)', () => {
  it('fastJumpToMessage(skipIfVisible): докручивает до дна, если последний пузырь виден, но чип «Просмотрено» скрыт за сгибом', () => {
    // maxScroll = 1400, сейчас scrollTop = 1375 → gap = 25 px (чип «Просмотрено» 29 px за сгибом, стрелка «вниз» горит).
    const container = makeContainer({
      rect: CONTAINER_RECT,
      scrollTop: 1375,
      scrollHeight: 2000,
      clientHeight: 600,
    });
    const lastMessage = makeElement();
    lastMessage.dataset.messageId = 'm-last';
    container.append(lastMessage);
    // Последний пузырь на 1911..1971 (под ним 29 px чип «Просмотрено»):
    // при scrollTop=1375 его экранный rect = [536, 596] — целиком внутри [0, 600].
    liveStub(lastMessage, container, 1911, 60);

    const onDone = vi.fn();
    const frames = makeFrameHarness();
    const jumped = fastJumpToMessage(container, 'm-last', null, {
      align: 'center',
      skipIfVisible: true,
      onDone,
    });
    expect(jumped).toBe(true);
    // Не пропустили синхронно: пошла плавная докрутка до самого дна (1400).
    expect(onDone).not.toHaveBeenCalled();
    frames.drain();
    expect(container.scrollTop).toBe(1400);
    expect(onDone).toHaveBeenCalledTimes(1);
    frames.restore();
  });

  it('fastJumpToMessage(skipIfVisible): видимая цитата в истории (gap > 48 px) по-прежнему не двигает скролл', () => {
    const container = makeContainer({
      rect: CONTAINER_RECT,
      scrollTop: 800,
      scrollHeight: 2000,
      clientHeight: 600,
    });
    const visibleMid = makeElement();
    visibleMid.dataset.messageId = 'm-mid';
    container.append(visibleMid);
    liveStub(visibleMid, container, 950, 60); // на экране [150, 210]

    const onDone = vi.fn();
    const jumped = fastJumpToMessage(container, 'm-mid', null, {
      align: 'center',
      skipIfVisible: true,
      onDone,
    });
    expect(jumped).toBe(true);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(container.scrollTop).toBe(800);
  });

  it('scrollMessageIntoView(resolveScrollTop): дожимает до нового дна, если после открытия стикер/медиа без размеров вырос на +208 px', () => {
    // На кадре 0: высота контента 2000 (стикер ещё 0 px → плашка на contentTop = 1900).
    let scrollHeight = 2000;
    const container = makeContainer({
      rect: { top: 0, bottom: 700, height: 700 },
      scrollTop: 1200,
      scrollHeight,
      clientHeight: 700,
    });
    Object.defineProperty(container, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    container.scrollTo = ((arg: ScrollToOptions | number) => {
      container.scrollTop = typeof arg === 'number' ? arg : (arg.top ?? 0);
    }) as typeof container.scrollTo;

    const divider = makeElement();
    divider.setAttribute('data-divider-for', 'm-sticker');
    container.append(divider);
    liveStub(divider, container, 1900, 31);

    const afterScroll = vi.fn();
    const frames = makeFrameHarness();
    scrollMessageIntoView(() => divider, container, {
      align: 'start',
      margin: 126,
      afterScroll,
      resolveScrollTop: (node, vp) => resolveUnreadAnchorScroll(vp, node)?.scrollTop ?? null,
    });

    // Кадр 0: сели на дно (2000 - 700 = 1300).
    expect(container.scrollTop).toBe(1300);
    expect(afterScroll).toHaveBeenCalledTimes(1);

    // Через 2 кадра стикер догрузился и вырос на +208 px → scrollHeight = 2208,
    // но весь хвост (308 px) всё ещё легко помещается в экран 700 px ниже DayBubble!
    scrollHeight = 2208;
    frames.step();
    expect(container.scrollTop).toBe(1508);
    expect(afterScroll).toHaveBeenCalledTimes(2);

    // Пользователь крутнул колесо вверх → доводка мгновенно уступает и не возвращает назад.
    container.dispatchEvent(new Event('wheel'));
    container.scrollTop = 1100;
    scrollHeight = 2300;
    frames.drain();
    expect(container.scrollTop).toBe(1100);
    frames.restore();
  });

  it('scrollMessageIntoView(resolveScrollTop): если рост медиа вытолкнул хвост выше экрана — переключается на контекст сверху над плашкой', () => {
    // Экран 700 px, contextMargin = 126 px. Плашка на contentTop = 1450.
    // Кадр 0: scrollHeight = 2000 → хвост 550 px <= 700 - 44 = 656 → сели на дно (1300).
    let scrollHeight = 2000;
    const container = makeContainer({
      rect: { top: 0, bottom: 700, height: 700 },
      scrollTop: 1200,
      scrollHeight,
      clientHeight: 700,
    });
    Object.defineProperty(container, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    container.scrollTo = ((arg: ScrollToOptions | number) => {
      container.scrollTop = typeof arg === 'number' ? arg : (arg.top ?? 0);
    }) as typeof container.scrollTo;

    const divider = makeElement();
    divider.setAttribute('data-divider-for', 'm-first');
    container.append(divider);
    liveStub(divider, container, 1450, 31);

    const frames = makeFrameHarness();
    scrollMessageIntoView(() => divider, container, {
      align: 'start',
      margin: 126,
      resolveScrollTop: (node, vp) => resolveUnreadAnchorScroll(vp, node)?.scrollTop ?? null,
    });
    expect(container.scrollTop).toBe(1300);

    // После догрузки 2 стикеров scrollHeight стал 2400 → хвост 950 px > 656 px:
    // доводка ставит плашку с контекстом 126 px сверху (1450 - 126 = 1324).
    scrollHeight = 2400;
    frames.step();
    expect(container.scrollTop).toBe(1324);
    frames.restore();
  });
});
