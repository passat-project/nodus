// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  replaceTopCard: vi.fn(),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useReplaceTopCard: () => h.replaceTopCard,
}));

import { useLetterBranch } from './use-letter-branch.js';

/** Тесты хука навигации «ёлочки» письма (#461, #1887). */
describe('useLetterBranch', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('хранит корень, переходит по связанному письму, возвращается назад и переключает панель', () => {
    const { result, rerender } = renderHook(({ id }) => useLetterBranch(id), {
      initialProps: { id: 'l-1' },
    });

    expect(result.current.rootId).toBe('l-1');
    expect(result.current.open).toBe(false);

    // Переход на то же письмо и пустой «Назад» — no-op.
    act(() => result.current.navigate('l-1'));
    expect(h.replaceTopCard).not.toHaveBeenCalled();
    act(() => result.current.back());
    expect(h.replaceTopCard).not.toHaveBeenCalled();

    act(() => result.current.navigate('l-2'));
    expect(h.replaceTopCard).toHaveBeenCalledWith({ kind: 'letter', id: 'l-2' });
    expect(result.current.open).toBe(true);
    expect(result.current.mounted).toBe(true);
    expect(result.current.canBack).toBe(true);

    rerender({ id: 'l-2' });
    expect(result.current.rootId).toBe('l-1');

    act(() => result.current.back());
    expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'letter', id: 'l-1' });
    expect(result.current.canBack).toBe(false);

    act(() => result.current.close());
    expect(result.current.open).toBe(false);
    act(() => result.current.toggle());
    expect(result.current.open).toBe(true);
  });

  it('корректно обрабатывает быструю серию переходов и двойной «Назад» без гонок (#1887)', () => {
    const { result, rerender } = renderHook(({ id }) => useLetterBranch(id), {
      initialProps: { id: 'l-1' },
    });

    act(() => result.current.navigate('l-2'));
    rerender({ id: 'l-2' });
    act(() => result.current.navigate('l-3'));
    rerender({ id: 'l-3' });

    act(() => {
      result.current.back();
      result.current.back();
    });
    expect(h.replaceTopCard).toHaveBeenNthCalledWith(3, { kind: 'letter', id: 'l-2' });
    expect(h.replaceTopCard).toHaveBeenNthCalledWith(4, { kind: 'letter', id: 'l-1' });
    expect(result.current.canBack).toBe(false);
  });

  it('не дублирует запись в истории при быстром двойном клике до коммита роутера (#1887)', () => {
    const { result, rerender } = renderHook(({ id }) => useLetterBranch(id), {
      initialProps: { id: 'l-1' },
    });

    act(() => {
      result.current.navigate('l-2');
      result.current.navigate('l-2');
    });
    expect(h.replaceTopCard).toHaveBeenCalledTimes(1);

    rerender({ id: 'l-2' });
    act(() => {
      result.current.back();
    });
    expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'letter', id: 'l-1' });

    // После возврата на l-1 повторный «Назад» уже пуст.
    rerender({ id: 'l-1' });
    act(() => result.current.back());
    expect(h.replaceTopCard).toHaveBeenCalledTimes(2);
  });
});
