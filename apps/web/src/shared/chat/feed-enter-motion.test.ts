/* eslint-disable nodus-internal/max-lines-warn -- юнит-тесты анимации входа сообщений ленты чата (#1525) */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  animateFeedAppend,
  computeFeedAppendPlan,
  FEED_BURST_DURATION_MS,
  FEED_INCOMING_DURATION_MS,
  FEED_SEND_DURATION_MS,
  getMessageEnterKind,
  isFeedAppendAnimating,
  markIncomingMessage,
  markOutgoingMessage,
  resetFeedEnterRegistry,
  subscribeFeedAppendEnd,
} from './feed-enter-motion.js';
import { stableMessageKey } from './message-key.js';
import { isFeedPinSuppressed, isScrollAnimating, releaseScrollOwner } from './scroll-owner.js';

describe('stableMessageKey (#1525)', () => {
  it('одинаков у оптимистичного темпа и серверного подтверждения, различает разных авторов', () => {
    const temp = { id: 'temp-uuid', clientMessageId: 'cid-1', author: { id: 'u1' } };
    const server = { id: 'server-uuid', clientMessageId: 'cid-1', author: { id: 'u1' } };
    const otherAuthor = { id: 'other-uuid', clientMessageId: 'cid-1', author: { id: 'u2' } };
    const fallback = { id: 'only-id', clientMessageId: '', author: { id: 'u1' } };

    expect(stableMessageKey(temp)).toBe(stableMessageKey(server));
    expect(stableMessageKey(temp)).toBe('u1:cid-1');
    expect(stableMessageKey(otherAuthor)).toBe('u2:cid-1');
    expect(stableMessageKey(otherAuthor)).not.toBe(stableMessageKey(temp));
    expect(stableMessageKey(fallback)).toBe('only-id');
  });
});

describe('реестр анимаций входа сообщений (#1525)', () => {
  let now = 1000;

  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    resetFeedEnterRegistry();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetFeedEnterRegistry();
  });

  it('определяет одиночную отправку и быстрый burst, не перебивается входящим и истекает по TTL', () => {
    expect(markOutgoingMessage('conv:1', 'u1:c1')).toBe('send');
    expect(getMessageEnterKind('u1:c1')).toBe('send');

    // Повтор через 200 мс — burst-режим.
    now += 200;
    expect(markOutgoingMessage('conv:1', 'u1:c2')).toBe('send-burst');
    expect(getMessageEnterKind('u1:c2')).toBe('send-burst');

    // markIncomingMessage не перебивает активную пометку своей отправки.
    markIncomingMessage('u1:c2');
    expect(getMessageEnterKind('u1:c2')).toBe('send-burst');

    // Чужое входящее получает 'incoming'.
    markIncomingMessage('u2:c3');
    expect(getMessageEnterKind('u2:c3')).toBe('incoming');

    // Через 1000 мс (> 700 мс) новая отправка снова одиночная 'send'.
    now += 1000;
    expect(markOutgoingMessage('conv:1', 'u1:c4')).toBe('send');

    // Спустя TTL записи пропадают.
    now += 2000;
    expect(getMessageEnterKind('u1:c1')).toBeNull();
    expect(getMessageEnterKind('u2:c3')).toBeNull();
    expect(getMessageEnterKind('u1:c4')).toBeNull();
    expect(getMessageEnterKind(undefined)).toBeNull();
  });
});

describe('computeFeedAppendPlan (#1525)', () => {
  it('длинная лента: ведёт чистый scrollTop без FLIP-трансформации', () => {
    const plan = computeFeedAppendPlan({
      prevMaxScroll: 400,
      prevClientHeight: 500,
      clientHeight: 500,
      scrollHeight: 956,
      scrollTop: 400,
      addedHeight: 56,
      kind: 'send',
    });
    expect(plan).toEqual({
      startScrollTop: 400,
      scrollDelta: 56,
      flipDelta: 0,
      durationMs: FEED_SEND_DURATION_MS,
    });
  });

  it('короткая лента без скролла: делает чистый GPU FLIP на всю высоту пузыря', () => {
    const plan = computeFeedAppendPlan({
      prevMaxScroll: 0,
      prevClientHeight: 600,
      clientHeight: 600,
      scrollHeight: 600,
      scrollTop: 0,
      addedHeight: 52,
      kind: 'incoming',
    });
    expect(plan).toEqual({
      startScrollTop: 0,
      scrollDelta: 0,
      flipDelta: 52,
      durationMs: FEED_INCOMING_DURATION_MS,
    });
  });

  it('пограничная лента (переполнение экрана): бесшовно делит подъём между scrollTop и FLIP', () => {
    const plan = computeFeedAppendPlan({
      prevMaxScroll: 0,
      prevClientHeight: 500,
      clientHeight: 500,
      scrollHeight: 520,
      scrollTop: 0,
      addedHeight: 50,
      kind: 'send',
    });
    expect(plan).toEqual({
      startScrollTop: 0,
      scrollDelta: 20,
      flipDelta: 30,
      durationMs: FEED_SEND_DURATION_MS,
    });
  });

  it('учитывает сжатие многострочного композера и остаток carryFlipY при burst', () => {
    const plan = computeFeedAppendPlan({
      prevMaxScroll: 0,
      prevClientHeight: 460,
      clientHeight: 500, // композер сжался на 40 px
      scrollHeight: 500,
      scrollTop: 0,
      addedHeight: 52,
      carryFlipY: 18,
      kind: 'send-burst',
    });
    expect(plan).toEqual({
      startScrollTop: 0,
      scrollDelta: 0,
      flipDelta: 30, // (52 - 40) + 18
      durationMs: FEED_BURST_DURATION_MS,
    });
  });

  it('возвращает null, если сдвига нет (композер сжался сильнее, чем вырос пузырь)', () => {
    const plan = computeFeedAppendPlan({
      prevMaxScroll: 300,
      prevClientHeight: 420,
      clientHeight: 500,
      scrollHeight: 770, // liveMax = 270 < prevScrollTop 300
      scrollTop: 300,
      addedHeight: 50,
      kind: 'send',
    });
    expect(plan).toBeNull();
  });
});

describe('animateFeedAppend (#1525)', () => {
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;
  /** Синтетические часы для `performance.now`, чтобы `suppressFeedPinBottom` не истекал под нагрузкой CI/CPU. */
  let fakeNow = 100;

  const flushFrame = (timestamp: number): void => {
    fakeNow = timestamp;
    const current = rafQueue;
    rafQueue = [];
    for (const item of current) item.cb(timestamp);
  };

  function makeViewport({
    scrollHeight,
    clientHeight,
    scrollTop,
  }: {
    scrollHeight: number;
    clientHeight: number;
    scrollTop: number;
  }): { viewport: HTMLDivElement; group: HTMLDivElement } {
    const viewport = document.createElement('div');
    const group = document.createElement('div');
    group.setAttribute('data-slot', 'message-group');
    viewport.appendChild(group);
    let top = scrollTop;
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (v: number) => {
          top = v;
        },
      },
    });
    return { viewport, group };
  }

  beforeEach(() => {
    rafQueue = [];
    nextRafId = 1;
    fakeNow = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('плавно анимирует scrollTop и снимает флаги по завершении', () => {
    const { viewport, group } = makeViewport({
      scrollHeight: 1060,
      clientHeight: 500,
      scrollTop: 500,
    });
    const onDone = vi.fn();

    animateFeedAppend({
      viewport,
      group,
      metrics: {
        prevMaxScroll: 500,
        prevClientHeight: 500,
        clientHeight: 500,
        scrollHeight: 1060,
        scrollTop: 500,
        addedHeight: 60,
        kind: 'send',
      },
      onDone,
    });

    expect(isFeedAppendAnimating(viewport)).toBe(true);
    expect(isScrollAnimating(viewport)).toBe(true);
    expect(isFeedPinSuppressed(viewport)).toBe(true);
    expect(viewport.dataset.feedAppending).toBe('true');
    expect(viewport.dataset.feedFlip).toBeUndefined();

    // Первый кадр (синтетическая метка t = 100): позиция ещё в стартовой точке.
    flushFrame(100);
    expect(viewport.scrollTop).toBe(500);
    expect(group.style.transform).toBe('');

    // Середина анимации (t = 0.5): кривая Telegram RiseProgress(0.5) ≈ 0.802 → ~548 px.
    flushFrame(100 + FEED_SEND_DURATION_MS / 2);
    expect(viewport.scrollTop).toBeGreaterThan(540);
    expect(viewport.scrollTop).toBeLessThan(556);
    expect(onDone).not.toHaveBeenCalled();

    // Конец анимации: точный снап в дно, флаги и подавление сняты, onDone и subscribeFeedAppendEnd(true) вызваны.
    const onEnd = vi.fn();
    const unsubEnd = subscribeFeedAppendEnd(viewport, onEnd);
    flushFrame(100 + FEED_SEND_DURATION_MS);
    expect(viewport.scrollTop).toBe(560);
    expect(isFeedAppendAnimating(viewport)).toBe(false);
    expect(isScrollAnimating(viewport)).toBe(false);
    expect(isFeedPinSuppressed(viewport)).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith(true);
    unsubEnd();
    flushFrame(100 + FEED_SEND_DURATION_MS + 16);
    expect(viewport.dataset.feedAppending).toBeUndefined();
    releaseScrollOwner(viewport);
  });

  const shortMetrics = (addedHeight: number, kind: 'send' | 'send-burst' = 'send') => ({
    prevMaxScroll: 0,
    prevClientHeight: 500,
    clientHeight: 500,
    scrollHeight: 500,
    scrollTop: 0,
    addedHeight,
    kind,
  });

  it('в короткой ленте анимирует translateY, скрывает ложный скроллбар и очищает всё при жесте', () => {
    const { viewport, group } = makeViewport({
      scrollHeight: 500,
      clientHeight: 500,
      scrollTop: 0,
    });
    const onDone = vi.fn();
    const onEnd = vi.fn();
    const unsubEnd = subscribeFeedAppendEnd(viewport, onEnd);
    const cancel = animateFeedAppend({ viewport, group, metrics: shortMetrics(48), onDone });

    expect(group.style.transform).toBe('translateY(48.00px)');
    expect(viewport.dataset.feedFlip).toBe('true');
    expect(viewport.dataset.feedAppending).toBe('true');

    flushFrame(200);
    flushFrame(200 + FEED_SEND_DURATION_MS / 2);
    const midY = Number.parseFloat(group.style.transform.replace(/[^0-9.]/g, ''));
    expect(midY).toBeGreaterThan(5);
    expect(midY).toBeLessThan(15);

    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
    // Повторный вызов `cancel` (например, при unmount после жеста) должен быть идемпотентным no-op (#1844).
    cancel();
    expect(isFeedAppendAnimating(viewport)).toBe(false);
    expect(isFeedPinSuppressed(viewport)).toBe(false);
    expect(group.style.transform).toBe('');
    expect(viewport.dataset.feedFlip).toBeUndefined();
    expect(viewport.dataset.feedAppending).toBeUndefined();
    expect(onDone).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith(false);
    unsubEnd();
  });

  it('при burst-отправке поверх активной анимации подхватывает недоигранный FLIP-остаток', () => {
    const { viewport, group } = makeViewport({
      scrollHeight: 500,
      clientHeight: 500,
      scrollTop: 0,
    });
    animateFeedAppend({ viewport, group, metrics: shortMetrics(48) });
    flushFrame(100);
    flushFrame(100 + FEED_SEND_DURATION_MS / 2);
    const carry = Number.parseFloat(group.style.transform.replace(/[^0-9.]/g, ''));
    expect(carry).toBeGreaterThan(5);

    animateFeedAppend({ viewport, group, metrics: shortMetrics(40, 'send-burst') });
    const combined = Number.parseFloat(group.style.transform.replace(/[^0-9.]/g, ''));
    expect(combined).toBeCloseTo(40 + carry, 1);

    flushFrame(300);
    flushFrame(300 + FEED_BURST_DURATION_MS);
    expect(group.style.transform).toBe('');
    expect(isFeedAppendAnimating(viewport)).toBe(false);
    expect(viewport.dataset.feedFlip).toBeUndefined();
  });
});
