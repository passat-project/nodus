// @vitest-environment jsdom
import { render, cleanup } from '@testing-library/react';
import { createElement, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetPopupAvoidZoneForTests,
  selectAvoidRect,
  usePopupAvoidZone,
} from './popup-avoid-zone.js';

/** Тесты реестра зоны обхода попапов над ChatComposer (#1502). */

function ComposerStub({
  rect,
  ariaHidden,
  visibility,
}: {
  rect: DOMRect;
  ariaHidden?: boolean;
  visibility?: 'visible' | 'hidden';
}) {
  const ref = useRef<HTMLDivElement>(null);
  usePopupAvoidZone(ref);
  return createElement(
    'div',
    { 'aria-hidden': ariaHidden ? 'true' : undefined },
    createElement('div', {
      style: visibility ? { visibility } : undefined,
      ref: (node: HTMLDivElement | null) => {
        ref.current = node;
        if (node) {
          node.getBoundingClientRect = () => rect;
        }
      },
    }),
  );
}

function makeRect(left: number, top: number, right: number, bottom: number): DOMRect {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('selectAvoidRect (#1502)', () => {
  it('выбирает только правый компоузер, когда одновременно открыты лента и тред', () => {
    const res = selectAvoidRect(
      [
        { left: 320, top: 700, right: 1480, bottom: 980 },
        { left: 1500, top: 910, right: 1900, bottom: 980 },
      ],
      1920,
      1000,
      1.25,
    );
    expect(res).toEqual({ left: 1500, top: 910, right: 1900, bottom: 980, dpr: 1.25 });
  });

  it('объединяет два компоузера, если на узком окне оба попадают в правую полосу', () => {
    const res = selectAvoidRect(
      [
        { left: 200, top: 820, right: 620, bottom: 900 },
        { left: 640, top: 860, right: 940, bottom: 900 },
      ],
      960,
      920,
      1,
    );
    expect(res).toEqual({ left: 200, top: 820, right: 940, bottom: 900, dpr: 1 });
  });

  it('округляет субпиксельный край наружу, не создавая вырожденный прямоугольник', () => {
    const res = selectAvoidRect(
      [{ left: 1919.6, top: 910.4, right: 1920, bottom: 910.8 }],
      1920,
      1000,
      1,
    );
    expect(res).toEqual({ left: 1919, top: 910, right: 1920, bottom: 911, dpr: 1 });
  });

  it('возвращает null для пустых, скрытых и левых компоузеров', () => {
    expect(selectAvoidRect([], 1920, 1000, 1)).toBeNull();
    expect(
      selectAvoidRect([{ left: 0, top: 900, right: 0, bottom: 960 }], 1920, 1000, 1),
    ).toBeNull();
    expect(
      selectAvoidRect([{ left: 100, top: 900, right: 600, bottom: 960 }], 1920, 1000, 1),
    ).toBeNull();
  });
});

describe('usePopupAvoidZone (#1502)', () => {
  let setPopupAvoidRect: ReturnType<typeof vi.fn<(rect: unknown) => Promise<void>>>;
  let resizeCallbacks: Array<() => void> = [];
  let intersectionCallbacks: Array<() => void> = [];
  let origResizeObserver: typeof ResizeObserver;
  let origIntersectionObserver: typeof IntersectionObserver;
  let origRaf: typeof window.requestAnimationFrame;
  let origCancelRaf: typeof window.cancelAnimationFrame;

  beforeEach(() => {
    vi.useFakeTimers();
    origResizeObserver = globalThis.ResizeObserver;
    origIntersectionObserver = globalThis.IntersectionObserver;
    origRaf = window.requestAnimationFrame;
    origCancelRaf = window.cancelAnimationFrame;
    __resetPopupAvoidZoneForTests();
    resizeCallbacks = [];
    intersectionCallbacks = [];
    setPopupAvoidRect = vi.fn<(rect: unknown) => Promise<void>>().mockResolvedValue(undefined);
    window.nodusDesktop = {
      shellVersion: '1.0.0',
      platform: 'windows',
      showPopup: vi.fn().mockResolvedValue(undefined),
      logPopupDecision: vi.fn().mockResolvedValue(undefined),
      setUnreadBadge: vi.fn().mockResolvedValue(undefined),
      flashTaskbar: vi.fn().mockResolvedValue(undefined),
      openExternal: vi.fn().mockResolvedValue(undefined),
      dismissPopups: vi.fn().mockResolvedValue(undefined),
      setUiTheme: vi.fn().mockResolvedValue(undefined),
      getShellInfo: vi.fn().mockResolvedValue({ version: '1.0.0', platform: 'windows' }),
      getUpdateState: vi.fn().mockResolvedValue({ status: 'idle', version: null }),
      applyUpdate: vi.fn().mockResolvedValue(undefined),
      shellReady: vi.fn().mockResolvedValue(undefined),
      setPopupAvoidRect,
      onEvent: vi.fn().mockReturnValue(() => undefined),
    };
    Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: 1.25, configurable: true });
    window.requestAnimationFrame = (cb) => {
      cb(0);
      return 1;
    };
    window.cancelAnimationFrame = () => undefined;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(() => cb([], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) {
        intersectionCallbacks.push(() => cb([], this as unknown as IntersectionObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    cleanup();
    __resetPopupAvoidZoneForTests();
    vi.useRealTimers();
    delete window.nodusDesktop;
    globalThis.ResizeObserver = origResizeObserver;
    globalThis.IntersectionObserver = origIntersectionObserver;
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;
  });

  it('отправляет геометрию при монтировании, обновляет с дебаунсом при росте и сбрасывает в null при размонтировании', () => {
    const rect = makeRect(1500, 910, 1900, 980);
    const view = render(createElement(ComposerStub, { rect }));
    expect(setPopupAvoidRect).toHaveBeenCalledTimes(1);
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith({
      left: 1500,
      top: 910,
      right: 1900,
      bottom: 980,
      dpr: 1.25,
    });

    // Дедуп: повторный ResizeObserver без смены высоты IPC не дёргает.
    resizeCallbacks.forEach((fn) => fn());
    vi.advanceTimersByTime(100);
    expect(setPopupAvoidRect).toHaveBeenCalledTimes(1);

    // Рост компоузера вверх на 48 px — новая координата уходит после короткого дебаунса.
    Object.assign(rect, { top: 862, height: 118 });
    resizeCallbacks.forEach((fn) => fn());
    vi.advanceTimersByTime(100);
    expect(setPopupAvoidRect).toHaveBeenCalledTimes(2);
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith({
      left: 1500,
      top: 862,
      right: 1900,
      bottom: 980,
      dpr: 1.25,
    });

    // Закрыли чат — зона немедленно сбрасывается в null.
    view.unmount();
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith(null);
  });

  it('сбрасывает зону при скрытии панели через aria-hidden/visibility и восстанавливает по transitionend/IntersectionObserver', () => {
    const rect = makeRect(1500, 910, 1900, 980);
    const view = render(
      createElement(ComposerStub, { rect, ariaHidden: false, visibility: 'visible' }),
    );
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith({
      left: 1500,
      top: 910,
      right: 1900,
      bottom: 980,
      dpr: 1.25,
    });

    // Скрыли панель (как закрытый AssistantPanel с aria-hidden + invisible без размонтирования).
    view.rerender(createElement(ComposerStub, { rect, ariaHidden: true, visibility: 'hidden' }));
    view.container.firstElementChild?.dispatchEvent(new Event('transitionend', { bubbles: true }));
    vi.advanceTimersByTime(100);
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith(null);

    // Снова открыли панель — IntersectionObserver возвращает зону обхода.
    view.rerender(createElement(ComposerStub, { rect, ariaHidden: false, visibility: 'visible' }));
    intersectionCallbacks.forEach((fn) => fn());
    vi.advanceTimersByTime(100);
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith({
      left: 1500,
      top: 910,
      right: 1900,
      bottom: 980,
      dpr: 1.25,
    });
  });

  it('сбрасывает зону в null при pagehide (F5 / перезагрузка портала)', () => {
    render(createElement(ComposerStub, { rect: makeRect(1500, 910, 1900, 980) }));
    window.dispatchEvent(new Event('pagehide'));
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith(null);
  });

  it('ничего не делает вне десктоп-оболочки и на старых оболочках без команды', () => {
    delete window.nodusDesktop;
    render(createElement(ComposerStub, { rect: makeRect(1500, 910, 1900, 980) }));
    expect(setPopupAvoidRect).not.toHaveBeenCalled();
    expect(resizeCallbacks).toHaveLength(0);
  });

  it('при закрытии правого треда пересчитывает зону для оставшегося компоузера и сбрасывает в null только после закрытия всех', () => {
    const channelRect = makeRect(320, 920, 1900, 980);
    const threadRect = makeRect(1500, 860, 1900, 980);
    const channelView = render(createElement(ComposerStub, { rect: channelRect }));
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith({
      left: 320,
      top: 920,
      right: 1900,
      bottom: 980,
      dpr: 1.25,
    });

    const threadView = render(createElement(ComposerStub, { rect: threadRect }));
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith({
      left: 320,
      top: 860,
      right: 1900,
      bottom: 980,
      dpr: 1.25,
    });

    threadView.unmount();
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith({
      left: 320,
      top: 920,
      right: 1900,
      bottom: 980,
      dpr: 1.25,
    });

    channelView.unmount();
    expect(setPopupAvoidRect).toHaveBeenLastCalledWith(null);
  });
});
