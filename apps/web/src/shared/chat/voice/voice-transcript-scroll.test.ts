// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isFeedPinSuppressed } from '../scroll-owner.js';
import {
  computeTranscriptTargetScrollTop,
  findScrollableFeedViewport,
  planTranscriptExpandScroll,
  releaseFeedAutoScroll,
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
});

describe('releaseFeedAutoScroll и planTranscriptExpandScroll (#1241)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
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
    panel.getBoundingClientRect = () =>
      ({
        top: bubbleBottom,
        bottom: bubbleBottom,
        left: 0,
        right: 300,
        width: 300,
        height: 0,
      }) as DOMRect;
    bubble.appendChild(panel);
    viewport.appendChild(bubble);
    document.body.appendChild(viewport);
    return { viewport, bubble, panel };
  }

  it('releaseFeedAutoScroll подавляет pinBottom и шлёт wheel для выхода из following-bottom', () => {
    const { viewport, bubble } = setupDom(200, 280, 600);
    const wheelSpy = vi.fn();
    viewport.addEventListener('wheel', wheelSpy);

    expect(findScrollableFeedViewport(bubble)).toBe(viewport);
    releaseFeedAutoScroll(bubble, 220);

    expect(isFeedPinSuppressed(viewport)).toBe(true);
    expect(wheelSpy).toHaveBeenCalledTimes(1);
  });

  it('planTranscriptExpandScroll возвращает null для верхнего пузыря и план для нижнего', () => {
    const topCase = setupDom(200, 280, 600);
    expect(planTranscriptExpandScroll(topCase.panel, 120, 220)).toBeNull();

    document.body.innerHTML = '';
    const bottomCase = setupDom(560, 660, 580);
    const plan = planTranscriptExpandScroll(bottomCase.panel, 200, 220);
    expect(plan).not.toBeNull();
    expect(plan?.startScrollTop).toBe(580);
    expect(plan?.endScrollTop).toBe(800);
    expect(plan?.snapToBottom).toBe(true);
  });
});
