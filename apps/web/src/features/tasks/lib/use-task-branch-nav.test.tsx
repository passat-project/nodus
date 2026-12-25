// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  replaceTopCard: vi.fn(),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useReplaceTopCard: () => h.replaceTopCard,
}));

import { useTaskBranchNav } from './use-task-branch-nav.js';

/** Тесты хука навигации по ветке подзадач внутри карточки (#1283). */
describe('useTaskBranchNav', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('хранит корень, переходит к подзадаче, возвращается назад и переключает панель ветки', () => {
    const { result, rerender } = renderHook(({ id }) => useTaskBranchNav(id), {
      initialProps: { id: 't-1' },
    });

    expect(result.current.rootId).toBe('t-1');
    expect(result.current.branchOpen).toBe(false);

    // Игнорирует переход на ту же задачу
    act(() => result.current.navigateInCard('t-1'));
    expect(h.replaceTopCard).not.toHaveBeenCalled();

    // Назад на пустой истории ничего не делает
    act(() => result.current.navigateBack());
    expect(h.replaceTopCard).not.toHaveBeenCalled();

    // Переход на дочернюю задачу сохраняет историю и открывает ветку
    act(() => result.current.navigateInCard('t-2'));
    expect(h.replaceTopCard).toHaveBeenCalledWith({ kind: 'task', id: 't-2' });
    expect(result.current.history).toEqual(['t-1']);
    expect(result.current.branchOpen).toBe(true);
    expect(result.current.branchMounted).toBe(true);

    rerender({ id: 't-2' });
    expect(result.current.rootId).toBe('t-1');

    // Возврат назад снимает последнюю запись из истории
    act(() => result.current.navigateBack());
    expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'task', id: 't-1' });
    expect(result.current.history).toEqual([]);

    // Закрытие и переключение панели ветки
    act(() => result.current.closeBranch());
    expect(result.current.branchOpen).toBe(false);
    act(() => result.current.toggleBranch());
    expect(result.current.branchOpen).toBe(true);
  });

  it('корректно обрабатывает быструю серию переходов и двойной клик «Назад» без гонок (#1879)', () => {
    const { result, rerender } = renderHook(({ id }) => useTaskBranchNav(id), {
      initialProps: { id: 't-1' },
    });

    act(() => result.current.navigateInCard('t-2'));
    rerender({ id: 't-2' });
    act(() => result.current.navigateInCard('t-3'));
    rerender({ id: 't-3' });
    expect(result.current.history).toEqual(['t-1', 't-2']);

    // Два быстрых вызова «Назад» подряд в одном act возвращают t-2, затем t-1.
    act(() => {
      result.current.navigateBack();
      result.current.navigateBack();
    });
    expect(h.replaceTopCard).toHaveBeenNthCalledWith(3, { kind: 'task', id: 't-2' });
    expect(h.replaceTopCard).toHaveBeenNthCalledWith(4, { kind: 'task', id: 't-1' });
    expect(result.current.history).toEqual([]);
  });

  it('не дублирует запись в истории при быстром двойном клике по одной подзадаче до коммита роутера (#1879)', () => {
    const { result, rerender } = renderHook(({ id }) => useTaskBranchNav(id), {
      initialProps: { id: 't-1' },
    });

    act(() => {
      result.current.navigateInCard('t-2');
      result.current.navigateInCard('t-2');
    });
    expect(h.replaceTopCard).toHaveBeenCalledTimes(1);
    expect(result.current.history).toEqual(['t-1']);

    rerender({ id: 't-2' });
    act(() => {
      result.current.navigateBack();
    });
    expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'task', id: 't-1' });
    expect(result.current.history).toEqual([]);
  });
});
