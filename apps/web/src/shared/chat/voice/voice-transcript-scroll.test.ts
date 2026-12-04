// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isFeedPinSuppressed, isScrollAnimating } from '../scroll-owner.js';
import {
  computeCollapseEndScrollTop,
  computeTranscriptTargetScrollTop,
  findScrollableFeedViewport,
  holdFeedScroll,
  planTranscriptExpandScroll,
} from './voice-transcript-scroll.js';

/** Модульные тесты расчёта плавного раскрытия транскрибации вниз (#1241). */
describe('computeTranscriptTargetScrollTop (#1241)', () => {
  it('возвращает null, если раскрытый пузырь целиком помещается в окне ленты', () => {
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 220,
        projectedBottom: 420,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 300,
        projectedMaxScrollTop: 500,
      }),
    ).toBeNull();
  });

  it('докручивает ровно на величину выхода нижнего пузыря за край + padding', () => {
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 460,
        projectedBottom: 790,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 300,
        projectedMaxScrollTop: 600,
      }),
    ).toEqual({ target: 406, snapToBottom: false });
  });

  it('для последнего сообщения прижимает ровно в projectedMaxScrollTop (snapToBottom=true)', () => {
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 420,
        projectedBottom: 764,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 400,
        projectedMaxScrollTop: 500,
      }),
    ).toEqual({ target: 500, snapToBottom: true });
  });

  it('не уводит верх пузыря (кнопку «^») за верхнюю границу ленты', () => {
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 140,
        projectedBottom: 900,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 100,
        projectedMaxScrollTop: 800,
      }),
    ).toEqual({ target: 124, snapToBottom: false });
  });

  it('остаток до дна ≤ 8 px забирает в анимацию, чтобы лента потом не прыгнула', () => {
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 120,
        projectedBottom: 900,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 100,
        projectedMaxScrollTop: 110,
      }),
    ).toEqual({ target: 110, snapToBottom: true });
  });
});

describe('computeCollapseEndScrollTop (#1241)', () => {
  it('при запасе прокрутки ниже экрана верх пузыря стоит на месте', () => {
    expect(computeCollapseEndScrollTop(300, 800, 200)).toBe(300);
  });

  it('у самого дна лента опускается ровно на высоту сворачивания', () => {
    expect(computeCollapseEndScrollTop(800, 800, 200)).toBe(600);
  });

  it('частичный запас: опускается только на недостающую величину', () => {
    expect(computeCollapseEndScrollTop(700, 800, 200)).toBe(600);
  });

  it('остаток до дна ≤ 8 px съедается сразу — без поздней доводки к низу', () => {
    expect(computeCollapseEndScrollTop(595, 800, 200)).toBe(600);
  });
});

describe('holdFeedScroll и planTranscriptExpandScroll (#1241)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function setupDom(bubbleTop: number, bubbleBottom: number, scrollTop = 500) {
    const viewport = document.createElement('div');
    viewport.style.overflowY = 'auto';
    Object.defineProperty(viewport, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 600, configurable: true });
    viewport.scrollTop = scrollTop;
    viewport.getBoundingClientRect = () =>
      ({ top: 100, bottom: 700, left: 0, right: 500, width: 500, height: 600 }) as DOMRect;

    const bubble = document.createElement('div');
    bubble.setAttribute('data-slot', 'bubble');
    bubble.getBoundingClientRect = () =>
      ({
        top: bubbleTop,
        bottom: bubbleBottom,
        left: 0,
        right: 300,
        width: 300,
        height: bubbleBottom - bubbleTop,
      }) as DOMRect;

    const panel = document.createElement('div');
    bubble.appendChild(panel);
    viewport.appendChild(bubble);
    document.body.appendChild(viewport);
    return { viewport, bubble, panel };
  }

  it('holdFeedScroll делает анимацию хозяином прокрутки и глушит scrollTo библиотеки', () => {
    vi.useFakeTimers();
    const { viewport, panel } = setupDom(200, 280, 600);
    const wheelSpy = vi.fn();
    viewport.addEventListener('wheel', wheelSpy);
    const nativeScrollTo = viewport.scrollTo;

    expect(findScrollableFeedViewport(panel)).toBe(viewport);
    const hold = holdFeedScroll(panel, 200, () => undefined);

    expect(hold?.viewport).toBe(viewport);
    expect(wheelSpy).toHaveBeenCalledTimes(1);
    expect(isScrollAnimating(viewport)).toBe(true);
    expect(isFeedPinSuppressed(viewport)).toBe(true);
    expect(viewport.scrollTo).not.toBe(nativeScrollTo);

    hold?.release();
    expect(isScrollAnimating(viewport)).toBe(false);
    vi.advanceTimersByTime(200);
    expect(viewport.scrollTo).toBe(nativeScrollTo);
  });

  it('жест читателя прерывает удержание и сразу возвращает scrollTo', () => {
    const { viewport, panel } = setupDom(200, 280, 600);
    const nativeScrollTo = viewport.scrollTo;
    const onInterrupt = vi.fn();
    holdFeedScroll(panel, 200, onInterrupt);

    viewport.dispatchEvent(new Event('pointerdown'));
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    expect(isScrollAnimating(viewport)).toBe(false);
    expect(viewport.scrollTo).toBe(nativeScrollTo);
  });

  it('planTranscriptExpandScroll возвращает null для верхнего пузыря и план для нижнего', () => {
    const topCase = setupDom(200, 280, 600);
    expect(planTranscriptExpandScroll(topCase.panel, topCase.viewport, 120)).toBeNull();

    document.body.innerHTML = '';
    const bottomCase = setupDom(560, 660, 580);
    const plan = planTranscriptExpandScroll(bottomCase.panel, bottomCase.viewport, 200);
    expect(plan).not.toBeNull();
    expect(plan?.startScrollTop).toBe(580);
    expect(plan?.endScrollTop).toBe(800);
    expect(plan?.snapToBottom).toBe(true);
  });
});
