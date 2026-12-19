// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { captureStripHold } from './feed-window-geometry.js';
import { FeedLayout, GAP, ROW_H } from './feed-layout.js';
import { block, ids, mountFeed, resetFeed, stripBlock } from './feed-window.fixture.js';

/** #1636: нижний якорь полосы обсуждения поста при смене ширины ленты. */

const STEP = ROW_H + GAP;
const HEADER = 20 + GAP;
const atBlock = (index: number, screen = 0): number => HEADER + index * STEP - screen;

const withStrip = () => ids(0, 120).map((id) => (id === 'b30' ? stripBlock(id) : block(id)));

function mountedWithStrip(extra = 0) {
  const layout = new FeedLayout();
  if (extra > 0) layout.extraOf.set('b30', extra);
  const feed = mountFeed(layout, withStrip());
  return { layout, feed };
}

function stripBottom(layout: FeedLayout): number {
  const strip = document.querySelector('[data-thread-strip]');
  if (!strip) throw new Error('полоса поста не смонтирована');
  return layout.rectOf(strip).bottom - layout.viewportTop;
}

afterEach(resetFeed);

describe('useFeedWindow — удержание полосы треда (#1636)', () => {
  it('сужение ленты: пост вырос — нижняя кромка полосы осталась в точке клика', () => {
    const { layout, feed } = mountedWithStrip();
    feed.scrollTo(atBlock(30, 100));
    const before = stripBottom(layout);
    expect(before).toBe(140);

    feed.holdStrip('b30');
    layout.extraOf.set('b30', 160);
    feed.resize();

    expect(stripBottom(layout)).toBeCloseTo(before, 1);
    // Обычный якорь (верх первого видимого ряда) уехал бы вниз вместе с постом.
    expect(layout.screenTop('[data-message-id="b30"]')).toBe(-60);
    expect(layout.scrollTop).toBe(atBlock(30, 100) + 160);
  });

  it('расширение ленты: пост сжался — нижняя кромка полосы осталась на месте', () => {
    const { layout, feed } = mountedWithStrip(160);
    feed.scrollTo(atBlock(30, 100));
    const before = stripBottom(layout);
    expect(before).toBe(300);

    feed.holdStrip('b30');
    layout.extraOf.set('b30', 0);
    feed.resize();

    expect(stripBottom(layout)).toBeCloseTo(before, 1);
    expect(layout.scrollTop).toBe(atBlock(30, 100) - 160);
  });

  it('снятие удержания возвращает обычный якорь (верх первого видимого ряда)', () => {
    const { layout, feed } = mountedWithStrip();
    feed.scrollTo(atBlock(30, 10));
    feed.holdStrip('b30');
    feed.holdStrip(null);

    layout.extraOf.set('b30', 100);
    feed.resize();

    expect(layout.screenTop('[data-message-id="b30"]')).toBe(10);
    expect(stripBottom(layout)).toBe(150);
  });

  it('ручная прокрутка во время удержания снимает его — лента не откатывает читателя', () => {
    const { layout, feed } = mountedWithStrip();
    feed.scrollTo(atBlock(30, 100));
    feed.holdStrip('b30');
    // Читатель крутит ленту дальше, пока идёт анимация ширины треда.
    act(() => {
      feed.viewport.dispatchEvent(new Event('wheel', { bubbles: true }));
    });
    const userScroll = atBlock(30, 100) + 200;
    feed.scrollTo(userScroll);
    layout.extraOf.set('b30', 160);
    feed.resize();
    // Обычный якорь: первый видимый ряд (b32) остаётся на месте; полоса
    // удержания его бы отменила и вернула scrollTop к точке клика.
    expect(layout.screenTop('[data-message-id="b32"]')).toBe(4);
    expect(layout.scrollTop).toBe(userScroll + 160);
  });

  it('повторный захват той же полосы после ручной отмены снова удерживает', () => {
    const { layout, feed } = mountedWithStrip();
    feed.scrollTo(atBlock(30, 100));
    feed.holdStrip('b30');
    act(() => {
      feed.viewport.dispatchEvent(new Event('wheel', { bubbles: true }));
    });
    feed.scrollTo(atBlock(30, 100) - 50);
    const before = stripBottom(layout);
    expect(before).toBe(190);

    // Закрытие того же треда до истечения 300 мс — новая эпоха, новый захват.
    feed.holdStrip('b30');
    layout.extraOf.set('b30', 160);
    feed.resize();

    expect(stripBottom(layout)).toBeCloseTo(before, 1);
    expect(layout.scrollTop).toBe(atBlock(30, 100) - 50 + 160);
  });

  it('не удерживает, если полоса не смонтирована или вне вьюпорта', () => {
    const { feed } = mountedWithStrip();
    expect(captureStripHold(feed.viewport, 'b30')).toBeNull();
    feed.scrollTo(atBlock(30, -100));
    expect(captureStripHold(feed.viewport, 'b30')).toBeNull();
  });

  it('клавиши прокрутки внутри редактируемого поля не снимают удержание (#1636)', () => {
    const { layout, feed } = mountedWithStrip();
    feed.scrollTo(atBlock(30, 100));
    const before = stripBottom(layout);
    feed.holdStrip('b30');

    const input = document.createElement('textarea');
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    input.remove();

    layout.extraOf.set('b30', 160);
    feed.resize();
    expect(stripBottom(layout)).toBeCloseTo(before, 1);
  });

  it('усечение scrollTop браузером при shift < 0 не ломает живой сдвиг полосы (#1636)', () => {
    const { layout, feed } = mountedWithStrip(160);
    const start = atBlock(30, 100);
    feed.scrollTo(start);
    const before = stripBottom(layout);
    feed.holdStrip('b30');

    // Сжимаем b30 (удержание требует -160 от start) и имитируем, что браузер
    // одновременно подрезал scrollTop на 20 px до нового max у конца списка.
    const savedViewportHeight = layout.viewportHeight;
    layout.extraOf.set('b30', 0);
    layout.scrollTop = start - 20;
    layout.viewportHeight = feed.viewport.scrollHeight - layout.scrollTop;
    feed.resize();

    // Без сброса previousScrollTop в applyScrollShift сработал бы clampedByBrowser:
    // цель посчиталась бы от start (+20 px ниже нужной точки), а не от живого scrollTop.
    expect(layout.scrollTop).toBe(start - 160);
    expect(stripBottom(layout)).toBeCloseTo(before, 1);
    layout.viewportHeight = savedViewportHeight;
  });

  it('исчезновение полосы из DOM сбрасывает удержание и не дёргает ленту при возврате (#1636)', () => {
    const { layout, feed } = mountedWithStrip();
    feed.scrollTo(atBlock(30, 100));
    feed.holdStrip('b30');

    // Перерисовываем без data-thread-strip у b30 → heldShift === null, удержание сброшено.
    const withoutStrip = ids(0, 120).map((id) => block(id));
    feed.renderBlocks(withoutStrip);
    layout.extraOf.set('b30', 120);
    feed.resize();

    // Полоса вернулась в DOM: удержание больше не активно, работает обычный якорь.
    feed.renderBlocks(withStrip());
    const scrollBefore = layout.scrollTop;
    layout.extraOf.set('b30', 220);
    feed.resize();
    expect(layout.scrollTop).toBe(scrollBefore);
  });
});
