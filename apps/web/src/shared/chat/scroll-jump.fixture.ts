import { vi } from 'vitest';

/** Инфраструктура jsdom: габариты через getBoundingClientRect-стабы,
 *  геометрия контейнера — defineProperty (jsdom не считает layout). */
export interface Rect {
  top: number;
  bottom: number;
  height: number;
}

export function rect(top: number, bottom: number): Rect {
  return { top, bottom, height: bottom - top };
}

export function makeElement(): HTMLElement {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
}

export function stubRects(el: HTMLElement, r: Rect): void {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(r as unknown as DOMRect);
}

export function makeContainer(opts: {
  rect: Rect;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}) {
  const el = makeElement();
  stubRects(el, opts.rect);
  Object.defineProperty(el, 'scrollTop', { value: opts.scrollTop, writable: true });
  Object.defineProperty(el, 'scrollHeight', { value: opts.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: opts.clientHeight, configurable: true });
  el.scrollTo = vi.fn();
  return el;
}

export const CONTAINER_RECT = rect(0, 600); // область ленты 600px

/** Живая геометрия строки: экранное положение зависит от scrollTop контейнера. */
export function liveStub(
  el: HTMLElement,
  container: HTMLElement,
  contentTop: number,
  height: number,
) {
  vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => {
    const top = contentTop - container.scrollTop;
    return rect(top, top + height) as unknown as DOMRect;
  });
}
