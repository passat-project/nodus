// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import { scrollMessageIntoView, scrollTopFor } from './scroll-jump.js';

/** Регресс живой проверки #1133 (Chromium 156): React пересоздал строку —
 *  захваченный узел вне документа, его rect нулевой; доводка считала
 *  delta = −(верх ленты + отступ) и тянула прокрутку к началу истории по
 *  кадру (лента уезжала к первой загруженной странице). Узел вне документа —
 *  цель исчезла: не «в начале», а «нет»; доводка гаснет. */

interface Rect {
  top: number;
  bottom: number;
  height: number;
}
const rect = (top: number, bottom: number): Rect => ({ top, bottom, height: bottom - top });

function makeContainer(scrollTop: number) {
  const el = document.createElement('div');
  document.body.append(el);
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(0, 600) as unknown as DOMRect);
  Object.defineProperty(el, 'scrollTop', { value: scrollTop, writable: true });
  Object.defineProperty(el, 'scrollHeight', { value: 20000, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: 600, configurable: true });
  el.scrollTo = vi.fn();
  return el;
}

/** Живая геометрия строки: экранное положение зависит от scrollTop контейнера. */
function liveRect(el: HTMLElement, container: HTMLElement, contentTop: number, height: number) {
  vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => {
    const top = contentTop - container.scrollTop;
    return rect(top, top + height) as unknown as DOMRect;
  });
}

function frames() {
  let queue: FrameRequestCallback[] = [];
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    queue.push(cb);
    return queue.length;
  });
  return {
    flush(times = 40) {
      for (let i = 0; i < times; i += 1) {
        const batch = queue;
        queue = [];
        for (const cb of batch) cb(0);
      }
    },
    restore: () => raf.mockRestore(),
  };
}

describe('scrollMessageIntoView — узел вне документа не цель (#1133)', () => {
  it('цель по отсоединённому узлу — прокрутка на месте, не в начало ленты', () => {
    const container = makeContainer(5000);
    const detached = document.createElement('div');
    expect(scrollTopFor(detached, container, { align: 'start' })).toBe(5000);
    vi.restoreAllMocks();
  });

  it('авто-режим: строку пересоздали — доводка не тянет ленту вверх', () => {
    const container = makeContainer(5000);
    const message = document.createElement('div');
    document.body.append(message);
    liveRect(message, container, 5048, 80); // цель ровно на месте: отступ 48
    const raf = frames();
    scrollMessageIntoView(message, container, { align: 'start', margin: 48 });
    expect(container.scrollTo).toHaveBeenCalledWith({ top: 5000, behavior: 'auto' });
    // React пересоздал строку: узел вне документа, rect нулевой — как в браузере.
    message.remove();
    vi.mocked(message.getBoundingClientRect).mockReturnValue(rect(0, 0) as unknown as DOMRect);
    raf.flush();
    expect(container.scrollTop).toBe(5000);
    raf.restore();
    vi.restoreAllMocks();
  });
});
