// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  VOICE_HOLD_CANCEL_PX,
  VOICE_HOLD_LOCK_PX,
  VOICE_HOLD_MIN_RECORD_MS,
  useVoiceHold,
} from './use-voice-hold.js';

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

  it('удержание дольше минимальной записи и отпускание сразу отправляют запись', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('holding');

    act(() => {
      vi.advanceTimersByTime(VOICE_HOLD_MIN_RECORD_MS + 150);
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

  it('удержание 350–900 мс после старта записи даёт подсказку, а не отправку с тостом too-short', async () => {
    const callbacks = makeCallbacks();
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    act(() => {
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });

    expect(callbacks.onDiscard).toHaveBeenCalledTimes(1);
    expect(callbacks.onHint).toHaveBeenCalledTimes(1);
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it('порог считается от фактического старта записи после медленного getUserMedia', async () => {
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
    // Медленный getUserMedia: 700 мс ожидания до реального старта записи.
    act(() => {
      vi.advanceTimersByTime(700);
    });
    await act(async () => {
      resolveStart?.(true);
      await Promise.resolve();
    });
    // После старта прошло меньше 1 с — это ещё не полноценное голосовое.
    act(() => {
      vi.advanceTimersByTime(500);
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

  it('отказ микрофона (onStart=false) сразу сбрасывает жест в idle без onDiscard', async () => {
    const callbacks = makeCallbacks();
    callbacks.onStart.mockResolvedValueOnce(false);
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    expect(result.current.state.phase).toBe('idle');
    expect(callbacks.onDiscard).not.toHaveBeenCalled();

    // Палец ещё на кнопке: свайп влево перед отпусканием не должен удалять запись.
    act(() => {
      window.dispatchEvent(
        pointerEvent('pointermove', {
          pointerId: 1,
          clientX: 300 - VOICE_HOLD_CANCEL_PX - 10,
          clientY: 600,
        }),
      );
      window.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    });
    expect(callbacks.onDiscard).not.toHaveBeenCalled();
    expect(callbacks.onSend).not.toHaveBeenCalled();

    // Следующее нажатие запускает новый жест.
    act(() => result.current.handlers.onPointerDown(downEvent({ pointerId: 2 })));
    await flush();
    expect(callbacks.onStart).toHaveBeenCalledTimes(2);
    expect(result.current.state.phase).toBe('holding');
    act(() => {
      window.dispatchEvent(pointerEvent('pointercancel', { pointerId: 2 }));
    });
  });

  it('отклонённый промис и синхронная ошибка onStart тоже сбрасывают жест в idle', async () => {
    const callbacks = makeCallbacks();
    callbacks.onStart.mockRejectedValueOnce(new Error('denied'));
    const { result } = renderHook(() => useVoiceHold({ enabled: true, ...callbacks }));

    act(() => result.current.handlers.onPointerDown(downEvent()));
    await flush();
    expect(result.current.state.phase).toBe('idle');
    expect(callbacks.onDiscard).not.toHaveBeenCalled();

    callbacks.onStart.mockImplementationOnce(() => {
      throw new Error('sync');
    });
    act(() => result.current.handlers.onPointerDown(downEvent({ pointerId: 3 })));
    expect(result.current.state.phase).toBe('idle');
    expect(callbacks.onDiscard).not.toHaveBeenCalled();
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
});
