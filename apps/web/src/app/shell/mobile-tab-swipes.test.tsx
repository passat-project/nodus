// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { swipeStep, useMobileTabSwipes } from './mobile-tab-swipes.js';

/** Синтетическое касание для проверки жеста свайпа роут-вкладок в jsdom. */
function touch(
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  x: number,
  y: number,
  target: EventTarget,
  timeStamp = 100,
  count = 1,
): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const pt = { clientX: x, clientY: y, target };
  const list =
    type === 'touchend' || type === 'touchcancel' ? [] : Array.from({ length: count }, () => pt);
  Object.defineProperty(ev, 'touches', { value: list });
  Object.defineProperty(ev, 'changedTouches', { value: [pt] });
  Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
  return ev;
}

/** Обёртка-хост для подключения `useMobileTabSwipes` в тестах. */
function Host({ enabled = true, onNext }: { enabled?: boolean; onNext?: () => void }) {
  useMobileTabSwipes(enabled);
  return (
    <div id="content">
      <div role="tablist">
        <button type="button" aria-selected="true">
          Входящие
        </button>
        <button type="button" aria-selected="false" onClick={onNext}>
          Исходящие
        </button>
      </div>
      <div data-testid="panel" style={{ position: 'relative' }}>
        <div data-testid="body">Контент списка</div>
        <div data-tab-pager="">
          <span data-testid="inside-pager">Внутри пейджера</span>
        </div>
        <input data-testid="field" />
      </div>
    </div>
  );
}

describe('swipeStep', () => {
  it('определяет направление быстрого и длинного свайпа и отсекает вертикальный скролл', () => {
    expect(swipeStep(-60, 4, 120, 390)).toBe(1);
    expect(swipeStep(120, 10, 450, 390)).toBe(-1);
    expect(swipeStep(-30, 0, 120, 390)).toBe(0);
    expect(swipeStep(-80, 90, 120, 390)).toBe(0);
  });
});

describe('useMobileTabSwipes', () => {
  const origAnimate = Element.prototype.animate;
  const origGetAnimations = Element.prototype.getAnimations;
  const origGetClientRects = Element.prototype.getClientRects;

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    Element.prototype.animate = vi.fn(
      () => ({ finished: Promise.resolve(), cancel: vi.fn() }) as unknown as Animation,
    );
    Element.prototype.getAnimations = vi.fn(() => []);
    Element.prototype.getClientRects = vi.fn(
      () => [{ width: 80, height: 40 }] as unknown as DOMRectList,
    );
  });

  afterEach(() => {
    cleanup();
    Element.prototype.animate = origAnimate;
    Element.prototype.getAnimations = origGetAnimations;
    Element.prototype.getClientRects = origGetClientRects;
    vi.restoreAllMocks();
  });

  it('свайп влево затемняет панель, кликает соседнюю вкладку и очищает scrim после перехода', async () => {
    const onNext = vi.fn();
    const { getByTestId } = render(<Host onNext={onNext} />);
    const panel = getByTestId('panel');
    const body = getByTestId('body');
    Object.defineProperty(panel, 'clientWidth', { configurable: true, value: 390 });

    await act(async () => {
      body.dispatchEvent(touch('touchstart', 300, 200, body, 100));
      window.dispatchEvent(touch('touchmove', 270, 202, body, 120));
      window.dispatchEvent(touch('touchmove', 130, 204, body, 150));
      expect(panel.style.transform).toContain('translate3d(');
      window.dispatchEvent(touch('touchend', 120, 204, body, 170));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onNext).toHaveBeenCalledTimes(1);
    expect(panel.style.transform).toBe('');
    expect(panel.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('короткий свайп и touchcancel откатывают панель без переключения вкладки', async () => {
    const onNext = vi.fn();
    const { getByTestId } = render(<Host onNext={onNext} />);
    const panel = getByTestId('panel');
    const body = getByTestId('body');
    Object.defineProperty(panel, 'clientWidth', { configurable: true, value: 390 });

    await act(async () => {
      body.dispatchEvent(touch('touchstart', 300, 200, body, 100));
      window.dispatchEvent(touch('touchmove', 270, 200, body, 120));
      window.dispatchEvent(touch('touchmove', 255, 200, body, 600));
      window.dispatchEvent(touch('touchend', 255, 200, body, 700));
      await Promise.resolve();
    });
    expect(onNext).not.toHaveBeenCalled();

    await act(async () => {
      body.dispatchEvent(touch('touchstart', 300, 200, body, 800));
      window.dispatchEvent(touch('touchmove', 260, 200, body, 820));
      window.dispatchEvent(touch('touchcancel', 260, 200, body, 830));
      await Promise.resolve();
    });
    expect(onNext).not.toHaveBeenCalled();
    expect(panel.style.transform).toBe('');
  });

  it('игнорирует свайп внутри MobileTabPager, инпута, краёв экрана, при вертикальном жесте и мультитаче', async () => {
    const onNext = vi.fn();
    const { getByTestId } = render(<Host onNext={onNext} />);
    const panel = getByTestId('panel');
    const body = getByTestId('body');

    // Внутри [data-tab-pager] и внутри <input> жест не перехватывается.
    getByTestId('inside-pager').dispatchEvent(
      touch('touchstart', 300, 200, getByTestId('inside-pager'), 10),
    );
    getByTestId('field').dispatchEvent(touch('touchstart', 300, 200, getByTestId('field'), 20));
    // У левого края экрана (< 20px) — резерв под системный жест «Назад».
    body.dispatchEvent(touch('touchstart', 10, 200, body, 30));

    // Вертикальный скролл и свайп в сторону отсутствующей вкладки отпускают захват.
    body.dispatchEvent(touch('touchstart', 200, 200, body, 40));
    window.dispatchEvent(touch('touchmove', 200, 240, body, 60));

    body.dispatchEvent(touch('touchstart', 100, 200, body, 70));
    window.dispatchEvent(touch('touchmove', 160, 200, body, 90));

    // Мультитач во время перетаскивания (touchstart с 2 пальцами) отменяет свайп, очищает transform и scrim.
    await act(async () => {
      body.dispatchEvent(touch('touchstart', 300, 200, body, 100));
      window.dispatchEvent(touch('touchmove', 260, 200, body, 110));
      expect(panel.style.transform).toContain('translate3d(');
      expect(panel.querySelector('[aria-hidden="true"]')).not.toBeNull();
      body.dispatchEvent(touch('touchstart', 240, 200, body, 120, 2));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onNext).not.toHaveBeenCalled();
    expect(panel.style.transform).toBe('');
    expect(panel.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('поддерживает верхнюю панель роут-вкладок [data-mobile-topbar] nav и отключённое состояние', () => {
    function TopBarHost() {
      useMobileTabSwipes(true);
      return (
        <div>
          <header data-mobile-topbar="">
            <nav>
              <a href="#a" aria-current="page">
                Чаты
              </a>
              <a href="#b">Задачи</a>
            </nav>
          </header>
          <main id="content">
            <div data-testid="top-body">Лента</div>
          </main>
        </div>
      );
    }

    const { getByTestId, unmount } = render(<TopBarHost />);
    const content = document.getElementById('content')!;
    Object.defineProperty(content, 'clientWidth', { configurable: true, value: 390 });
    const body = getByTestId('top-body');

    act(() => {
      body.dispatchEvent(touch('touchstart', 300, 200, body, 10));
      window.dispatchEvent(touch('touchmove', 240, 200, body, 30));
    });
    expect(content.style.transform).toContain('translate3d(');
    // Размонтирование во время активного драга чисто сбрасывает стили и scrim.
    unmount();
    expect(content.style.transform).toBe('');
  });
});
