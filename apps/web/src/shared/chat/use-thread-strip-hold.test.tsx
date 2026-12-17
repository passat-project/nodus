// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { STRIP_HOLD_MS, useThreadStripHold } from './use-thread-strip-hold.js';

/** #1636: удержание полосы поста на время анимации ширины окна треда. */
describe('useThreadStripHold (#1636)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('открытие треда держит полосу открытого поста, по таймеру снимает', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useThreadStripHold(id, 300),
      { initialProps: { id: null as string | null } },
    );
    expect(result.current).toBeNull();
    rerender({ id: 'm1' });
    expect(result.current?.messageId).toBe('m1');
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(result.current?.messageId).toBe('m1');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBeNull();
  });

  it('закрытие треда держит полосу закрываемого поста', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useThreadStripHold(id, 300),
      { initialProps: { id: 'm1' as string | null } },
    );
    // Лента сразу смонтирована с открытым тредом — не удерживаем.
    expect(result.current).toBeNull();
    rerender({ id: null });
    expect(result.current?.messageId).toBe('m1');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current).toBeNull();
  });

  it('переключение на другой тред держит полосу нового поста', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useThreadStripHold(id, 300),
      { initialProps: { id: 'm1' as string | null } },
    );
    rerender({ id: 'm2' });
    expect(result.current?.messageId).toBe('m2');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current).toBeNull();
  });

  it('быстрое закрытие во время удержания перезапускает таймер, не теряя цель', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useThreadStripHold(id, 300),
      { initialProps: { id: null as string | null } },
    );
    rerender({ id: 'm1' });
    expect(result.current?.messageId).toBe('m1');
    act(() => {
      vi.advanceTimersByTime(200);
    });
    rerender({ id: null });
    expect(result.current?.messageId).toBe('m1');
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current?.messageId).toBe('m1');
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(result.current).toBeNull();
  });

  it('быстрое закрытие того же поста — новая эпоха захвата', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useThreadStripHold(id, 300),
      { initialProps: { id: null as string | null } },
    );
    rerender({ id: 'm1' });
    const first = result.current;
    expect(first?.messageId).toBe('m1');
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender({ id: null });
    expect(result.current?.messageId).toBe('m1');
    expect(result.current?.epoch).toBeGreaterThan(first!.epoch);
  });

  it('таймер по умолчанию — длительность перехода плюс запас', () => {
    expect(STRIP_HOLD_MS).toBeGreaterThan(240);
    expect(STRIP_HOLD_MS).toBeLessThanOrEqual(320);
  });
});
