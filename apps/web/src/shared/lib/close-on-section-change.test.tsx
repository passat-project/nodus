// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useCloseWhenChanged } from './close-on-section-change.js';

/**
 * Глобальные оверлеи оболочки закрываются при уходе из раздела (#1544):
 * смена pathname (значения) закрывает открытый оверлей, смена подсекции
 * (то же значение) — нет; закрытый оверлей close не получает.
 */
describe('useCloseWhenChanged (#1544)', () => {
  it('смена значения закрывает открытый оверлей', () => {
    const close = vi.fn();
    const { rerender } = renderHook(
      ({ value, active }: { value: string; active: boolean }) =>
        useCloseWhenChanged(value, active, close),
      { initialProps: { value: '/chat', active: true } },
    );
    rerender({ value: '/tasks', active: true });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('то же значение (поиск, стек карточек на том же pathname) не закрывает', () => {
    const close = vi.fn();
    const { rerender } = renderHook(
      ({ value, active }: { value: string; active: boolean }) =>
        useCloseWhenChanged(value, active, close),
      { initialProps: { value: '/chat', active: true } },
    );
    rerender({ value: '/chat', active: true });
    rerender({ value: '/chat', active: true });
    expect(close).not.toHaveBeenCalled();
  });

  it('закрытый оверлей close не получает', () => {
    const close = vi.fn();
    const { rerender } = renderHook(
      ({ value, active }: { value: string; active: boolean }) =>
        useCloseWhenChanged(value, active, close),
      { initialProps: { value: '/chat', active: false } },
    );
    rerender({ value: '/tasks', active: false });
    expect(close).not.toHaveBeenCalled();
  });

  it('повторная смена значения после закрытия — один close на смену', () => {
    const close = vi.fn();
    const { rerender } = renderHook(
      ({ value, active }: { value: string; active: boolean }) =>
        useCloseWhenChanged(value, active, close),
      { initialProps: { value: '/chat', active: true } },
    );
    rerender({ value: '/tasks', active: true });
    rerender({ value: '/home', active: true });
    expect(close).toHaveBeenCalledTimes(2);
  });
});
