// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { backgroundUnreadScrollTop, unreadDividerContextMargin } from './unread-scroll-margin.js';

function makeViewport(opts: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const viewport = document.createElement('div');
  Object.defineProperty(viewport, 'scrollHeight', { value: opts.scrollHeight, configurable: true });
  Object.defineProperty(viewport, 'clientHeight', { value: opts.clientHeight, configurable: true });
  Object.defineProperty(viewport, 'scrollTop', { value: opts.scrollTop, configurable: true });
  viewport.getBoundingClientRect = () =>
    ({
      top: 0,
      bottom: opts.clientHeight,
      height: opts.clientHeight,
      left: 0,
      right: 400,
      width: 400,
    }) as DOMRect;
  return viewport;
}

function makeAnchor(contentTop: number, scrollTop: number, height = 24) {
  const el = document.createElement('div');
  el.getBoundingClientRect = () =>
    ({
      top: contentTop - scrollTop,
      bottom: contentTop - scrollTop + height,
      height,
      left: 0,
      right: 400,
      width: 400,
    }) as DOMRect;
  return el;
}

describe('unreadDividerContextMargin (#1569)', () => {
  it('держит контекст 18% высоты вьюпорта в пределах [96..180] px', () => {
    expect(unreadDividerContextMargin(0)).toBe(112);
    expect(unreadDividerContextMargin(400)).toBe(96);
    expect(unreadDividerContextMargin(800)).toBe(144);
    expect(unreadDividerContextMargin(1200)).toBe(180);
  });
});

describe('backgroundUnreadScrollTop (#1569)', () => {
  it('свёрнутый вьюпорт нулевой высоты возвращает null (дотяжка откладывается)', () => {
    const viewport = makeViewport({ scrollHeight: 2000, clientHeight: 0, scrollTop: 500 });
    expect(backgroundUnreadScrollTop(viewport, null)).toBeNull();
  });

  it('короткая пачка (1–3 сообщения): докручивает до самого низа', () => {
    const viewport = makeViewport({ scrollHeight: 1180, clientHeight: 800, scrollTop: 200 });
    const anchor = makeAnchor(1000, 200);
    // bottomTarget = 380 <= maxTopToKeepAnchor (1000 - 144 = 856) → самый низ 380.
    expect(backgroundUnreadScrollTop(viewport, anchor)).toBe(380);
  });

  it('длинная пачка (100 сообщений): останавливается на плашке с контекстом сверху', () => {
    const viewport = makeViewport({ scrollHeight: 6000, clientHeight: 800, scrollTop: 200 });
    const anchor = makeAnchor(1000, 200);
    // bottomTarget = 5200 > maxTopToKeepAnchor (1000 - 144 = 856) → 856.
    expect(backgroundUnreadScrollTop(viewport, anchor)).toBe(856);
  });
});
