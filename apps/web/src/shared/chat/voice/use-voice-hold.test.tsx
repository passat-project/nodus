// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VOICE_HOLD_CANCEL_PX, VOICE_HOLD_LOCK_PX, useVoiceHold } from './use-voice-hold.js';

/** Тесты жеста удержания микрофона на телефоне (#1301). */

function pointerEvent(type: string, init: PointerEventInit = {}): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, init);
  return event;
}

function downEvent(init: PointerEventInit = {}): ReactPointerEvent<HTMLElement> {
  return {
    isPrimary: true,
    pointerType: 'touch',
    button: 0,
    pointerId: 1,
    clientX: 300,
    clientY: 600,
    preventDefault: vi.fn(),
    ...init,
  } as unknown as ReactPointerEvent<HTMLElement>;
}

function clickEvent(detail: number): ReactMouseEvent<HTMLElement> {
  return { detail, preventDefault: vi.fn() } as unknown as ReactMouseEvent<HTMLElement>;
}

function makeCallbacks() {
  return {
    onStart: vi.fn(async () => true),
    onSend: vi.fn(),
    onDiscard: vi.fn(),
    onHint: vi.fn(),
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('useVoiceHold (#1301)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('удержание и отпускание после порога сразу отправляют запись', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('holding');

    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => {
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });

    expect(callbacks.onSend).toHaveBeenCalledTimes(1);
    expect(callbacks.onDiscard).not.toHaveBeenCalled();
    expect(callbacks.onHint).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('idle');
  });

  it('короткий тап отменяет запись и показывает подсказку «удерживайте»', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    act(() => {
      vi.advanceTimersByTime(120);
    });
    act(() => {
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });

    expect(callbacks.onDiscard).toHaveBeenCalledTimes(1);
    expect(callbacks.onHint).toHaveBeenCalledTimes(1);
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it('свайп влево взводит отмену, отпускание удаляет запись', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    act(() => {
      window.dispatchEvent(
        pointerEvent('pointermove', {
          pointerId: 1,
          clientX: 300 - VOICE_HOLD_CANCEL_PX - 10,
          clientY: 600,
        }),
      );
    });

    expect(result.current.state.cancelArmed).toBe(true);
    expect(result.current.state.cancelProgress).toBe(1);

    act(() => {
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });
    expect(callbacks.onDiscard).toHaveBeenCalledTimes(1);
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it('свайп вверх закрепляет запись: отпускание не отправляет и не удаляет', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    act(() => {
      window.dispatchEvent(
        pointerEvent('pointermove', {
          pointerId: 1,
          clientX: 300,
          clientY: 600 - VOICE_HOLD_LOCK_PX - 10,
        }),
      );
    });

    expect(result.current.state.phase).toBe('locked');
    expect(result.current.state.lockArmed).toBe(true);

    act(() => {
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });
    expect(callbacks.onSend).not.toHaveBeenCalled();
    expect(callbacks.onDiscard).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('idle');
  });

  it('отпускание во время запроса доступа к микрофону не отправляет пустую запись', async () => {
    let resolveStart: ((value: boolean) => void) | undefined;
    const callbacks = makeCallbacks();
    callbacks.onStart.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    act(() => {
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });

    expect(callbacks.onDiscard).toHaveBeenCalledTimes(1);
    expect(callbacks.onHint).not.toHaveBeenCalled();
    expect(callbacks.onSend).not.toHaveBeenCalled();

    await act(async () => {
      resolveStart?.(true);
      await Promise.resolve();
    });
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it('touchcancel сбрасывает незакреплённую запись и сохраняет закреплённую', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    act(() => {
      window.dispatchEvent(pointerEvent('pointercancel', { pointerId: 1 }));
    });
    expect(callbacks.onDiscard).toHaveBeenCalledTimes(1);

    callbacks.onDiscard.mockClear();
    act(() => result.current.handlers.onPointerDown(downEvent({ pointerId: 2 })));
    await flush();
    act(() => {
      window.dispatchEvent(
        pointerEvent('pointermove', { pointerId: 2, clientX: 300, clientY: 520 }),
      );
    });
    act(() => {
      window.dispatchEvent(pointerEvent('pointercancel', { pointerId: 2 }));
    });
    expect(callbacks.onDiscard).not.toHaveBeenCalled();
  });

  it('игнорирует второй палец и непервичный указатель', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent({ isPrimary: false })));
    expect(callbacks.onStart).not.toHaveBeenCalled();

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    act(() => result.current.handlers.onPointerDown(downEvent({ pointerId: 9 })));
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });
  });

  it('на ПК (enabled=false) жест не перехватывает клик', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: false, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    expect(callbacks.onStart).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('idle');
  });

  it('клавиатурный клик (detail=0) запускает запись, клик после жеста — нет', () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onClick(clickEvent(0)));
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);

    act(() => result.current.handlers.onClick(clickEvent(1)));
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);
  });

  it('размонтирование во время удержания освобождает микрофон', async () => {
    const callbacks = makeCallbacks();
    const { result, unmount } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    unmount();
    expect(callbacks.onDiscard).toHaveBeenCalledTimes(1);
  });

  it('прогресс жеста растёт до порогов и не срабатывает раньше', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    act(() => {
      window.dispatchEvent(
        pointerEvent('pointermove', {
          pointerId: 1,
          clientX: 300 - VOICE_HOLD_CANCEL_PX / 2,
          clientY: 600 - VOICE_HOLD_LOCK_PX / 2,
        }),
      );
    });

    expect(result.current.state.cancelArmed).toBe(false);
    expect(result.current.state.phase).toBe('holding');
    expect(result.current.state.cancelProgress).toBeCloseTo(0.5, 1);
    expect(result.current.state.lockProgress).toBeCloseTo(0.5, 1);
  });
});
