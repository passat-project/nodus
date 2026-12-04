// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  computeTranscriptScrollDelta,
  findScrollableFeedViewport,
  followTranscriptExpand,
} from './voice-transcript-scroll.js';

/** Модульные тесты геометрии скролла при раскрытии транскрибации (#1241). */
describe('computeTranscriptScrollDelta (#1241)', () => {
  it('докручивает ленту вниз ровно на величину выхода нижнего пузыря за край + padding', () => {
    const delta = computeTranscriptScrollDelta({
      anchorTop: 520,
      bubbleTop: 520,
      bubbleBottom: 820,
      viewportTop: 100,
      viewportBottom: 700,
    });
    expect(delta).toBe(132);
  });

  it('не уводит верх пузыря с кнопкой «^» за верхнюю границу ленты при большом раскрытии', () => {
    const delta = computeTranscriptScrollDelta({
      anchorTop: 140,
      bubbleTop: 140,
      bubbleBottom: 900,
      viewportTop: 100,
      viewportBottom: 700,
    });
    expect(delta).toBe(28);
  });

  it('оставляет скролл неподвижным (0), если пузырь целиком помещается и не смещался', () => {
    const delta = computeTranscriptScrollDelta({
      anchorTop: 220,
      bubbleTop: 220,
      bubbleBottom: 420,
      viewportTop: 100,
      viewportBottom: 700,
    });
    expect(delta).toBe(0);
  });

  it('компенсирует утягивание верхнего пузыря вверх (pinBottom после F5), удерживая кнопку под курсором', () => {
    const delta = computeTranscriptScrollDelta({
      anchorTop: 260,
      bubbleTop: 180,
      bubbleBottom: 380,
      viewportTop: 100,
      viewportBottom: 700,
    });
    expect(delta).toBe(-80);
  });
});

describe('findScrollableFeedViewport и followTranscriptExpand (#1241)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('находит скроллируемый предок и докручивает scrollTop на кадре rAF', () => {
    const viewport = document.createElement('div');
    viewport.style.overflowY = 'auto';
    Object.defineProperty(viewport, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 600, configurable: true });
    viewport.scrollTop = 100;
    viewport.getBoundingClientRect = () =>
      ({ top: 100, bottom: 700, left: 0, right: 500, width: 500, height: 600 }) as DOMRect;

    const bubble = document.createElement('div');
    bubble.setAttribute('data-slot', 'bubble');
    bubble.getBoundingClientRect = () =>
      ({ top: 520, bottom: 800, left: 0, right: 300, width: 300, height: 280 }) as DOMRect;

    const panel = document.createElement('div');
    bubble.appendChild(panel);
    viewport.appendChild(bubble);
    document.body.appendChild(viewport);

    expect(findScrollableFeedViewport(bubble)).toBe(viewport);

    let rafCb: FrameRequestCallback | null = null;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCb = cb;
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);

    const stop = followTranscriptExpand(panel, 520);
    expect(rafCb).not.toBeNull();
    rafCb!(performance.now());
    expect(viewport.scrollTop).toBe(212);
    stop();
  });
});
