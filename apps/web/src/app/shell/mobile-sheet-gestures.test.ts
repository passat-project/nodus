// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useMobileSheetGestures } from './mobile-sheet-gestures.js';

function makeTouch(
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  x: number,
  y: number,
  target: EventTarget,
  count = 1,
  timeStamp = 100,
): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const pt = { clientX: x, clientY: y, target };
  const list = type === 'touchend' || type === 'touchcancel' ? [] : Array(count).fill(pt);
  Object.defineProperty(ev, 'touches', { value: list });
  Object.defineProperty(ev, 'changedTouches', { value: [pt] });
  Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
  return ev;
}

describe('useMobileSheetGestures', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function mountSheet() {
    const sheet = document.createElement('div');
    sheet.setAttribute('data-mobile-sheet', 'true');
    Object.defineProperty(sheet, 'offsetHeight', { configurable: true, value: 400 });
    const body = document.createElement('div');
    body.setAttribute('data-mobile-form-body', '');
    sheet.appendChild(body);
    document.body.appendChild(sheet);
    return { sheet, body };
  }

  it('откатывает шторку на touchcancel и при мультитаче без отправки Escape', () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useMobileSheetGestures(true));
    const { sheet } = mountSheet();
    const esc = vi.fn();
    sheet.addEventListener('keydown', esc);

    sheet.dispatchEvent(makeTouch('touchstart', 150, 100, sheet, 1, 100));
    document.dispatchEvent(makeTouch('touchmove', 150, 120, sheet, 1, 110));
    document.dispatchEvent(makeTouch('touchmove', 150, 180, sheet, 1, 120));
    expect(sheet.style.transform).toContain('translate3d(0, 60px, 0)');

    // Второй палец во время перетаскивания приходит через touchstart (count = 2) и сразу откатывает шторку.
    sheet.dispatchEvent(makeTouch('touchstart', 150, 190, sheet, 2, 125));
    vi.advanceTimersByTime(300);
    expect(esc).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');

    // Второй палец в touchmove также безопасно откатывает шторку.
    sheet.dispatchEvent(makeTouch('touchstart', 150, 100, sheet, 1, 140));
    document.dispatchEvent(makeTouch('touchmove', 150, 120, sheet, 1, 150));
    document.dispatchEvent(makeTouch('touchmove', 150, 180, sheet, 1, 160));
    document.dispatchEvent(makeTouch('touchmove', 150, 200, sheet, 2, 170));
    vi.advanceTimersByTime(300);
    expect(esc).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');

    // Прерывание жеста системой (touchcancel) откатывает шторку.
    sheet.dispatchEvent(makeTouch('touchstart', 150, 100, sheet, 1, 200));
    document.dispatchEvent(makeTouch('touchmove', 150, 120, sheet, 1, 210));
    document.dispatchEvent(makeTouch('touchmove', 150, 240, sheet, 1, 220));
    document.dispatchEvent(makeTouch('touchcancel', 150, 240, sheet, 1, 230));
    vi.advanceTimersByTime(300);
    expect(esc).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');
    unmount();
  });

  it('при закрытии свайпом вниз шлёт Escape и возвращает лист, если Escape перехвачен (анти-deadlock)', () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useMobileSheetGestures(true));
    const { sheet } = mountSheet();
    const esc = vi.fn((e: KeyboardEvent) => e.preventDefault());
    sheet.addEventListener('keydown', esc);

    sheet.dispatchEvent(makeTouch('touchstart', 150, 100, sheet, 1, 100));
    document.dispatchEvent(makeTouch('touchmove', 150, 115, sheet, 1, 110));
    document.dispatchEvent(makeTouch('touchmove', 150, 280, sheet, 1, 140));
    document.dispatchEvent(makeTouch('touchend', 150, 280, sheet, 1, 150));

    expect(sheet.style.transform).toBe('translate3d(0, 100%, 0)');

    // После плавной анимации уезда (280–340ms) отправляется Escape.
    vi.advanceTimersByTime(360);
    expect(esc).toHaveBeenCalledTimes(1);

    // Лист остался в DOM (Escape перехвачен формой) — анти-deadlock возвращает его на экран.
    vi.advanceTimersByTime(350);
    expect(sheet.style.transform).toBe('');
    unmount();
  });

  it('защищает заполненную форму от короткого флика и при открытой клавиатуре сначала убирает её', () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useMobileSheetGestures(true));
    const form = document.createElement('div');
    form.setAttribute('data-mobile-form', '');
    Object.defineProperty(form, 'offsetHeight', { configurable: true, value: 500 });
    const input = document.createElement('input');
    input.value = 'Важная задача';
    form.appendChild(input);
    document.body.appendChild(form);
    const esc = vi.fn();
    form.addEventListener('keydown', esc);

    // Короткий быстрый флик по заполненной форме откатывается, Escape не отправляется.
    form.dispatchEvent(makeTouch('touchstart', 150, 100, form, 1, 100));
    document.dispatchEvent(makeTouch('touchmove', 150, 115, form, 1, 110));
    document.dispatchEvent(makeTouch('touchmove', 150, 215, form, 1, 150));
    document.dispatchEvent(makeTouch('touchend', 150, 215, form, 1, 160));
    vi.advanceTimersByTime(300);
    expect(esc).not.toHaveBeenCalled();
    expect(form.style.transform).toBe('');

    // При открытой клавиатуре свайп вниз снимает фокус с поля и возвращает шторку на экран.
    input.focus();
    document.documentElement.style.setProperty('--keyboard-inset', '320px');
    form.dispatchEvent(makeTouch('touchstart', 150, 100, form, 1, 200));
    document.dispatchEvent(makeTouch('touchmove', 150, 115, form, 1, 210));
    document.dispatchEvent(makeTouch('touchmove', 150, 190, form, 1, 250));
    document.dispatchEvent(makeTouch('touchend', 150, 190, form, 1, 260));
    vi.advanceTimersByTime(300);
    expect(document.activeElement).not.toBe(input);
    expect(esc).not.toHaveBeenCalled();
    expect(form.style.transform).toBe('');

    document.documentElement.style.removeProperty('--keyboard-inset');
    unmount();
  });
});
