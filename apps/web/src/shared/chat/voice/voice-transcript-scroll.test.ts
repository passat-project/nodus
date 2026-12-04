// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  computeTranscriptTargetScrollTop,
  findScrollableFeedViewport,
  suppressFeedPinOnce,
  syncViewportOnTranscriptExpand,
} from './voice-transcript-scroll.js';

/** Модульные тесты синхронного pre-paint скролла при раскрытии транскрибации (#1241). */
describe('computeTranscriptTargetScrollTop (#1241)', () => {
  it('возвращает null, если раскрытый пузырь целиком помещается в окне ленты', () => {
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 220,
        bubbleBottom: 420,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 300,
        maxScrollTop: 500,
      }),
    ).toBeNull();
  });

  it('докручивает ровно на величину выхода нижнего пузыря за край + padding', () => {
    // Лента 100..700, пузырь 460..790 → вылез на 90 + 16 = 106px → scrollTop 300 + 106 = 406.
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 460,
        bubbleBottom: 790,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 300,
        maxScrollTop: 600,
      }),
    ).toBe(406);
  });

  it('для последнего сообщения прижимает ровно в maxScrollTop без «недокрута»', () => {
    // После докрутки до дна оставалось бы 20px (≤ 48px) → прижимаем ровно в 500.
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 420,
        bubbleBottom: 764,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 400,
        maxScrollTop: 500,
      }),
    ).toBe(500);
  });

  it('не уводит верх пузыря (кнопку «^») за верхнюю границу ленты', () => {
    expect(
      computeTranscriptTargetScrollTop({
        bubbleTop: 140,
        bubbleBottom: 900,
        viewportTop: 100,
        viewportBottom: 700,
        scrollTop: 100,
        maxScrollTop: 800,
      }),
    ).toBe(124);
  });
});

describe('syncViewportOnTranscriptExpand и suppressFeedPinOnce (#1241)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function setupDom(bubbleTop: number, bubbleBottom: number, scrollTop = 200) {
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

  it('для верхнего пузыря ставит noPinOnce и не трогает scrollTop', () => {
    const { viewport, bubble, panel } = setupDom(200, 380, 600);
    expect(findScrollableFeedViewport(bubble)).toBe(viewport);
    syncViewportOnTranscriptExpand(panel);
    expect(viewport.scrollTop).toBe(600);
    expect(viewport.dataset.noPinOnce).toBe('1');
  });

  it('для нижнего пузыря сразу докручивает scrollTop до дна', () => {
    const { viewport, panel } = setupDom(450, 780, 500);
    syncViewportOnTranscriptExpand(panel);
    expect(viewport.scrollTop).toBe(600);
  });

  it('suppressFeedPinOnce выставляет флаг на ближайшем скроллере', () => {
    const { viewport, panel } = setupDom(200, 380, 500);
    suppressFeedPinOnce(panel);
    expect(viewport.dataset.noPinOnce).toBe('1');
  });
});
