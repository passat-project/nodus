// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { ROW_H, FeedLayout, fakeViewport, rect } from './history-loader.fixture.js';
import { captureHistoryAnchor, restoreHistoryAnchor } from './history-scroll-anchor.js';

describe('Якорь преппенда — чистые функции (#1125)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  /** Вьюпорт со строкой «a» на высоте rowTop от начала контента. */
  function viewportWith(rowTop: number) {
    const layout = new FeedLayout();
    const viewport = fakeViewport(layout);
    const row = document.createElement('div');
    row.setAttribute('data-message-id', 'a');
    row.getBoundingClientRect = () => rect(layout.screen(rowTop), ROW_H);
    viewport.append(row);
    document.body.append(viewport);
    return { viewport, layout, row };
  }

  it('строк нет — якоря нет', () => {
    expect(captureHistoryAnchor(fakeViewport(new FeedLayout()))).toBeNull();
  });

  it('якорь — верхняя строка в координатах контента, не экрана', () => {
    const { viewport, layout } = viewportWith(500);
    layout.scrollTop = 300;
    const anchor = captureHistoryAnchor(viewport)!;
    expect(anchor.messageId).toBe('a');
    expect(anchor.contentTop).toBe(500);
    expect(restoreHistoryAnchor(viewport, anchor)).toBe(true); // строка на месте
    expect(layout.scrollTop).toBe(300);
  });

  it('строка уехала на высоту страницы — scrollTop ровно на эту высоту', () => {
    const { viewport, layout, row } = viewportWith(0);
    layout.scrollTop = 60;
    const anchor = captureHistoryAnchor(viewport)!;
    const page = ROW_H * 3;
    row.getBoundingClientRect = () => rect(layout.screen(page), ROW_H);
    expect(restoreHistoryAnchor(viewport, anchor)).toBe(true);
    expect(layout.scrollTop).toBe(60 + page);
  });

  it('строка-якорь пересоздана (серии пересобрались) — находится по id', () => {
    const { viewport, layout, row } = viewportWith(0);
    layout.scrollTop = 20;
    const anchor = captureHistoryAnchor(viewport)!;
    const reborn = document.createElement('div');
    reborn.setAttribute('data-message-id', 'a');
    reborn.getBoundingClientRect = () => rect(layout.screen(ROW_H), ROW_H);
    row.replaceWith(reborn);
    expect(restoreHistoryAnchor(viewport, anchor)).toBe(true);
    expect(layout.scrollTop).toBe(20 + ROW_H);
  });

  it('строка-якорь исчезла из ленты — false, ленту не трогаем', () => {
    const { viewport, layout, row } = viewportWith(0);
    layout.scrollTop = 60;
    const anchor = captureHistoryAnchor(viewport)!;
    row.remove();
    expect(restoreHistoryAnchor(viewport, anchor)).toBe(false);
    expect(layout.scrollTop).toBe(60);
  });
});
