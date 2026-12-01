// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import {
  fastJumpDistance,
  fastJumpToEnd,
  fastJumpToMessage,
  scrollMessageIntoView,
} from './scroll-jump.js';
import type { FeedWindowApi } from './use-feed-window.js';
import {
  CONTAINER_RECT,
  frameClock,
  liveStub,
  makeContainer,
  makeElement,
  rect,
} from './scroll-jump.fixture.js';

describe('Telegram-перелёт через окно ленты (#1134): fastJumpToMessage и fastJumpToEnd', () => {
  const farFeed = (scrollTop = 0): HTMLElement =>
    makeContainer({ rect: CONTAINER_RECT, scrollTop, scrollHeight: 30000, clientHeight: 600 });

  it('дальний прыжок вверх к старому сообщению: 1 reveal окна с расширенным запасом, пред-прыжок на maxDistance, 0 afterScroll в полёте, вспышка в конце', () => {
    const container = farFeed(28000); // читатель внизу истории
    const maxDist = fastJumpDistance(container); // 750 px при clientHeight 600
    const row = makeElement();
    row.dataset.messageId = 'old-1';
    const reveal = vi.fn<FeedWindowApi['reveal']>((_id, onReady) => {
      container.append(row);
      liveStub(row, container, 1500, 80); // цель далеко наверху
      onReady(row);
      return true;
    });
    const afterScroll = vi.fn();
    const onDone = vi.fn();
    const feedWindow: FeedWindowApi = {
      reveal,
      revealTail: () => false,
      restore: () => false,
      mountAround: () => false,
      isTailMounted: () => true,
      scrollTarget: () => 1240,
      afterScroll,
    };

    const h = frameClock();
    const ok = fastJumpToMessage(container, 'old-1', feedWindow, {
      align: 'center',
      onDone,
    });
    expect(ok).toBe(true);
    // Окно смонтировано ровно ОДИН раз без flushSync с запасом (>= maxDistance + clientHeight + 500).
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal.mock.calls[0]![2]).toBeGreaterThanOrEqual(maxDist + 600 + 500);
    // Пред-прыжок: стартуем СНИЗУ от цели ровно на maxDist (28000 → 1240 + 750 = 1990).
    const goal = 1500 - (600 - 80) / 2; // 1240
    expect(container.scrollTop).toBe(goal + maxDist);
    expect(onDone).not.toHaveBeenCalled();

    // Во время кадров анимации afterScroll НЕ дёргается (0 пересборок окна в полёте).
    h.flush(60);
    expect(container.scrollTop).toBeLessThan(goal + maxDist);
    expect(container.scrollTop).toBeGreaterThan(goal);
    expect(afterScroll).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    // По завершении: точная посадка на цели, 1 вызов afterScroll и 1 вспышка onDone.
    for (let i = 0; i < 12; i += 1) h.flush(50);
    expect(container.scrollTop).toBe(goal);
    expect(afterScroll).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    h.restore();
  });

  it('стрелка «вниз» из глубины истории (fastJumpToEnd): 1 revealTail, пред-прыжок, плавный доезд без этапов', () => {
    const container = farFeed(1000); // далеко наверху (maxScroll = 29400)
    const maxDist = fastJumpDistance(container);
    const revealTail = vi.fn<FeedWindowApi['revealTail']>((onReady) => {
      onReady();
      return true;
    });
    const afterScroll = vi.fn();
    const feedWindow: FeedWindowApi = {
      reveal: () => false,
      revealTail,
      restore: () => false,
      mountAround: () => false,
      isTailMounted: () => false,
      scrollTarget: () => null,
      afterScroll,
    };

    const h = frameClock();
    fastJumpToEnd(container, feedWindow, 'smooth');
    expect(revealTail).toHaveBeenCalledTimes(1);
    expect(revealTail.mock.calls[0]![1]).toBeGreaterThanOrEqual(maxDist + 500);
    expect(container.scrollTop).toBe(29400 - maxDist);

    // В полёте: гладкое движение к низу, 0 вызовов afterScroll.
    h.flush(60);
    expect(container.scrollTop).toBeGreaterThan(29400 - maxDist);
    expect(container.scrollTop).toBeLessThan(29400);
    expect(afterScroll).not.toHaveBeenCalled();

    for (let i = 0; i < 12; i += 1) h.flush(50);
    expect(container.scrollTop).toBe(29400);
    expect(afterScroll).toHaveBeenCalledTimes(1);
    h.restore();
  });

  it('цели нет в ленте (scrollTarget → null) — fastJumpToMessage возвращает false без скролла', () => {
    const container = farFeed(300);
    const onDone = vi.fn();
    const feedWindow: FeedWindowApi = {
      reveal: () => false,
      revealTail: () => false,
      restore: () => false,
      mountAround: vi.fn(() => false),
      isTailMounted: () => true,
      scrollTarget: () => null,
      afterScroll: vi.fn(),
    };
    expect(fastJumpToMessage(container, 'missing', feedWindow, { align: 'center', onDone })).toBe(
      false,
    );
    expect(container.scrollTop).toBe(300);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('перелёт прерван колесом — замер там, где едет, onDone молчит', () => {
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
    container.dispatchEvent(new Event('wheel'));
    for (let i = 0; i < 20; i += 1) h.flush(50);
    expect(midway).toBeGreaterThan(0);
    expect(container.scrollTop).toBe(midway);
    expect(onDone).not.toHaveBeenCalled();
    h.restore();
  });

  it('мгновенный режим behavior:"auto" тоже вызывает onDone (подсветка цели не теряется)', () => {
    const container = farFeed();
    const node = makeElement();
    liveStub(node, container, 1500, 80);
    const onDone = vi.fn();
    const h = frameClock();
    container.scrollTo = vi.fn();
    scrollMessageIntoView(node, container, { align: 'center', behavior: 'auto', onDone });
    expect(onDone).toHaveBeenCalledTimes(1);
    h.restore();
  });

  it('доводка ждёт строку цели несколько кадров и правит по ней', () => {
    const container = farFeed();
    let node: HTMLElement | null = null;
    const afterScroll = vi.fn();
    const h = frameClock();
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
    const h = frameClock();
    container.scrollTo = vi.fn();
    scrollMessageIntoView(() => null, container, { align: 'start', afterScroll });
    expect(afterScroll).toHaveBeenCalledTimes(1); // сам автоскролл
    const scheduled = vi.mocked(requestAnimationFrame).mock.calls.length;
    for (let i = 0; i < 12; i += 1) h.flush(16);
    expect(afterScroll).toHaveBeenCalledTimes(1);
    expect(vi.mocked(requestAnimationFrame).mock.calls.length).toBeLessThan(scheduled + 10);
    h.restore();
  });
});
