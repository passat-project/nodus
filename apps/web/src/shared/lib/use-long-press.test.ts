// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLongPress } from './use-long-press.js';

function fakeTouchEvent(x: number, y: number, target: EventTarget | null = document.body) {
  return {
    touches: [{ clientX: x, clientY: y }],
    target,
  } as unknown as React.TouchEvent;
}

describe('useLongPress', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('вызывает callback после удержания и подавляет последующий синтетический click', () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress, { durationMs: 350 }));

    act(() => {
      result.current.onTouchStart(fakeTouchEvent(100, 100));
      vi.advanceTimersByTime(350);
    });
    expect(onLongPress).toHaveBeenCalledTimes(1);

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    act(() => {
      result.current.onClickCapture({
        preventDefault,
        stopPropagation,
      } as unknown as React.MouseEvent);
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
  });

  it('отменяет таймер при сдвиге пальца больше порога или раннем отпускании', () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress, { durationMs: 350 }));

    act(() => {
      result.current.onTouchStart(fakeTouchEvent(100, 100));
      result.current.onTouchMove(fakeTouchEvent(100, 120));
      vi.advanceTimersByTime(500);
    });
    expect(onLongPress).not.toHaveBeenCalled();

    act(() => {
      result.current.onTouchStart(fakeTouchEvent(50, 50));
      vi.advanceTimersByTime(200);
      result.current.onTouchEnd();
      vi.advanceTimersByTime(300);
    });
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('не запускает таймер, когда enabled=false или canStart возвращает false', () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() =>
      useLongPress(onLongPress, { enabled: false, durationMs: 100 }),
    );
    act(() => {
      result.current.onTouchStart(fakeTouchEvent(10, 10));
      vi.advanceTimersByTime(200);
    });
    expect(onLongPress).not.toHaveBeenCalled();

    const { result: filtered } = renderHook(() =>
      useLongPress(onLongPress, { canStart: () => false, durationMs: 100 }),
    );
    act(() => {
      filtered.current.onTouchStart(fakeTouchEvent(10, 10));
      vi.advanceTimersByTime(200);
    });
    expect(onLongPress).not.toHaveBeenCalled();
  });
});
