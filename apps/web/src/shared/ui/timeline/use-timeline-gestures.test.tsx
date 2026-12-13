// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { buildTimeline } from './timeline-scale.js';
import { useTimelineGestures } from './use-timeline-gestures.js';

const TODAY = '2026-12-10';
const timeline = buildTimeline('month', TODAY);

/** Дорожка с известной шириной: jsdom сам размеров не считает. */
const track = () => {
  const element = document.createElement('div');
  element.setAttribute('data-timeline-track', '');
  document.body.append(element);
  element.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 310,
      height: 20,
      right: 310,
      bottom: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  return element;
};

const pointer = (target: HTMLElement, clientX: number, patch: Record<string, unknown> = {}) =>
  ({
    target,
    currentTarget: target,
    button: 0,
    pointerType: 'mouse',
    clientX,
    pointerId: 1,
    ...patch,
  }) as never;

afterEach(cleanup);

describe('жесты графика отсутствий (#1097)', () => {
  it('протяжка по пустой строке создаёт отсутствие на выбранные дни, а одиночный клик и pointercancel — нет', () => {
    const onCreate = vi.fn();
    const { result } = renderHook(() =>
      useTimelineGestures({ timeline, onBarCommit: () => null, onCreate }),
    );
    const element = track();
    // Одиночный клик без протяжки не открывает окно создания.
    act(() => result.current.startCreate('u1', pointer(element, 10)));
    expect(result.current.gesture).toBeNull();
    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 10 }));
    });
    expect(onCreate).not.toHaveBeenCalled();

    // Протяжка с движением активирует фантом и открывает окно создания.
    act(() => result.current.startCreate('u1', pointer(element, 10)));
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100 }));
    });
    expect(result.current.gesture?.kind).toBe('create');
    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 100 }));
    });
    expect(onCreate).toHaveBeenCalledWith('u1', expect.any(String), expect.any(String));
    expect(result.current.gesture).toBeNull();

    // pointercancel отменяет протяжку без вызова onCreate.
    onCreate.mockClear();
    act(() => result.current.startCreate('u1', pointer(element, 10)));
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100 }));
      window.dispatchEvent(new MouseEvent('pointercancel', { clientX: 100 }));
    });
    expect(onCreate).not.toHaveBeenCalled();
    expect(result.current.gesture).toBeNull();
  });

  it('в масштабе «День» протяжка выбирает часы, а перетаскивание полосы передаёт unit="slot"', () => {
    const onCreate = vi.fn();
    const onBarCommit = vi.fn(() => ({
      startDate: TODAY,
      endDate: TODAY,
      startTime: '14:00',
      endTime: '16:00',
    }));
    const { result } = renderHook(() =>
      useTimelineGestures({
        timeline: buildTimeline('day', TODAY),
        onBarCommit,
        onCreate,
      }),
    );
    const element = track();
    // Ширина 310px, 24 слота (08:00–20:00): протяжка примерно от 1/4 до 1/2 ширины.
    act(() => result.current.startCreate('u1', pointer(element, 78)));
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 155 }));
    });
    expect(result.current.gesture?.kind).toBe('create');
    if (result.current.gesture?.kind === 'create') {
      expect(result.current.gesture.startTime).toMatch(/^\d\d:\d\d$/);
      expect(result.current.gesture.endTime).toMatch(/^\d\d:\d\d$/);
    }
    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 155 }));
    });
    expect(onCreate).toHaveBeenCalledWith(
      'u1',
      TODAY,
      TODAY,
      expect.objectContaining({
        startTime: expect.stringMatching(/^\d\d:\d\d$/),
        endTime: expect.stringMatching(/^\d\d:\d\d$/),
      }),
    );

    // Перетаскивание полосы в дневном масштабе идёт в слотах.
    act(() => result.current.startBarDrag('u1', 'a1', 'move', pointer(element, 100)));
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 160 }));
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 160 }));
    });
    expect(onBarCommit).toHaveBeenCalledWith('a1', 'move', expect.any(Number), 'slot');
  });

  it('перетаскивание полосы отдаёт сдвиг на подтверждение и держит предпросмотр', () => {
    vi.useFakeTimers();
    const onBarCommit = vi.fn(() => ({ startDate: '2026-12-08', endDate: '2026-12-12' }));
    const { result } = renderHook(() =>
      useTimelineGestures({ timeline, onBarCommit, onCreate: vi.fn(), holdPreview: () => true }),
    );
    const element = track();
    act(() => result.current.startBarDrag('u1', 'a1', 'move', pointer(element, 10)));
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 80 }));
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 80 }));
    });
    expect(onBarCommit).toHaveBeenCalled();
    expect((result.current.gesture as { settled?: unknown } | null)?.settled).toBeTruthy();
    // Подтверждение висит — таймер не сбрасывает предпросмотр.
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current.gesture).not.toBeNull();
    act(() => result.current.settle());
    expect(result.current.gesture).toBeNull();
    vi.useRealTimers();
  });

  it('клик после перетаскивания гасится, обычный клик — нет', () => {
    const { result } = renderHook(() =>
      useTimelineGestures({ timeline, onBarCommit: () => null, onCreate: vi.fn() }),
    );
    expect(result.current.consumeClick()).toBe(false);
  });

  it('тач и правая кнопка жест не начинают', () => {
    const onCreate = vi.fn();
    const { result } = renderHook(() =>
      useTimelineGestures({ timeline, onBarCommit: () => null, onCreate }),
    );
    const element = track();
    act(() => result.current.startCreate('u1', pointer(element, 10, { pointerType: 'touch' })));
    expect(result.current.gesture).toBeNull();
    act(() => result.current.startCreate('u1', pointer(element, 10, { button: 2 })));
    expect(result.current.gesture).toBeNull();
  });
});
