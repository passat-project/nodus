// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  sectionFromPathname,
  useCloseOnSectionChange,
  useCloseWhenChanged,
} from './close-on-section-change.js';

// Канон тестов: мок роутера с управляемым pathname (mobile-bottom-nav).
let mockPathname = '/chat';

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: mockPathname } }),
}));

/**
 * Глобальные оверлеи оболочки закрываются при уходе из раздела (#1544):
 * смена pathname закрывает открытый оверлей, смена подсекции (то же
 * значение) — нет; закрытый оверлей close не получает.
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

describe('useCloseOnSectionChange — интеграция с роутером (#1544)', () => {
  it('уход из раздела (pathname сменился) закрывает оверлей', () => {
    const close = vi.fn();
    const { rerender } = renderHook(() => useCloseOnSectionChange(true, close));
    mockPathname = '/tasks';
    rerender();
    expect(close).toHaveBeenCalledTimes(1);
    mockPathname = '/chat';
  });

  it('смена подсекции на том же pathname не закрывает', () => {
    const close = vi.fn();
    const { rerender } = renderHook(() => useCloseOnSectionChange(true, close));
    rerender();
    rerender();
    expect(close).not.toHaveBeenCalled();
  });

  it('переключение беседы (/chat/$id), страниц БЗ (/company/kb/*) и отчётов не закрывает, а уход из раздела или в /company закрывает', () => {
    expect(sectionFromPathname('/chat/conv-1')).toBe('/chat');
    expect(sectionFromPathname('/company/kb/pages/p1')).toBe('/company/kb');
    expect(sectionFromPathname('/company')).toBe('/company');

    const close = vi.fn();
    mockPathname = '/chat/conv-1';
    const { rerender } = renderHook(() => useCloseOnSectionChange(true, close));
    mockPathname = '/chat/conv-2';
    rerender();
    expect(close).not.toHaveBeenCalled();

    mockPathname = '/company/kb/spaces/s1';
    rerender();
    expect(close).toHaveBeenCalledTimes(1);

    mockPathname = '/company/kb/pages/p2';
    rerender();
    expect(close).toHaveBeenCalledTimes(1);

    mockPathname = '/company';
    rerender();
    expect(close).toHaveBeenCalledTimes(2);
    mockPathname = '/chat';
  });
});
