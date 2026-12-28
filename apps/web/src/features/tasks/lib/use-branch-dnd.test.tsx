// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import type { DragEndEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import type { TaskBranchNode } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { STANDALONE_DROP_ID } from '../components/task-branch-node.js';
import { useBranchDnd } from './use-branch-dnd.js';

/** Фабрика узла дерева ветки для тестов drag-and-drop. */
function makeNode(
  id: string,
  children: TaskBranchNode[] = [],
  overrides: Partial<TaskBranchNode> = {},
): TaskBranchNode {
  return {
    id,
    number: 1,
    title: `Задача ${id}`,
    hidden: false,
    systemState: 'active',
    stageColor: 'info',
    stageName: 'В работе',
    children,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('useBranchDnd (#1965)', () => {
  const grandchild = makeNode('gc');
  const childA = makeNode('a', [grandchild]);
  const childB = makeNode('b');
  const closedChild = makeNode('closed', [], { systemState: 'closed' });
  const hiddenChild = makeNode('hidden', [], { hidden: true });
  const root = makeNode('root', [childA, childB, closedChild, hiddenChild]);

  it('проверяет допустимые и запрещённые цели сброса (цикл, себя, родитель, закрытая, скрытая, standalone)', () => {
    const onReparent = vi.fn();
    const { result } = renderHook(() =>
      useBranchDnd({
        root,
        enabled: true,
        collapsed: new Set<string>(),
        onExpand: vi.fn(),
        onReparent,
      }),
    );

    expect(result.current.isInvalidDropTarget('b')).toBe(true);

    act(() => {
      result.current.onDragStart({
        active: { id: 'a', data: { current: { node: childA, parentId: 'root' } } },
      } as unknown as DragStartEvent);
    });

    expect(result.current.isInvalidDropTarget('a')).toBe(true);
    expect(result.current.isInvalidDropTarget('root')).toBe(true);
    expect(result.current.isInvalidDropTarget('gc')).toBe(true);
    expect(result.current.isInvalidDropTarget('closed')).toBe(true);
    expect(result.current.isInvalidDropTarget('hidden')).toBe(true);
    expect(result.current.isInvalidDropTarget('missing')).toBe(true);
    expect(result.current.isInvalidDropTarget('b')).toBe(false);
    expect(result.current.isInvalidDropTarget(STANDALONE_DROP_ID)).toBe(false);

    // Бросок на валидную цель `b` вызывает onReparent.
    act(() => {
      result.current.onDragEnd({ over: { id: 'b' } } as unknown as DragEndEvent);
    });
    expect(onReparent).toHaveBeenCalledWith('a', 'b', 'root');

    // Бросок подзадачи на STANDALONE_DROP_ID передаёт nextParentId = null.
    act(() => {
      result.current.onDragStart({
        active: { id: 'b', data: { current: { node: childB, parentId: 'root' } } },
      } as unknown as DragStartEvent);
    });
    act(() => {
      result.current.onDragEnd({ over: { id: STANDALONE_DROP_ID } } as unknown as DragEndEvent);
    });
    expect(onReparent).toHaveBeenCalledWith('b', null, 'root');

    // Корневую задачу нельзя бросить на STANDALONE_DROP_ID.
    act(() => {
      result.current.onDragStart({
        active: { id: 'root', data: { current: { node: root, parentId: null } } },
      } as unknown as DragStartEvent);
    });
    expect(result.current.isInvalidDropTarget(STANDALONE_DROP_ID)).toBe(true);
    act(() => {
      result.current.onDragEnd({ over: { id: STANDALONE_DROP_ID } } as unknown as DragEndEvent);
    });
    expect(onReparent).toHaveBeenCalledTimes(2);
  });

  it('автоматически раскрывает свёрнутый узел через 700 мс и сбрасывает таймер при отмене', () => {
    vi.useFakeTimers();
    const onExpand = vi.fn();
    const { result } = renderHook(() =>
      useBranchDnd({
        root,
        enabled: false,
        collapsed: new Set(['a']),
        onExpand,
        onReparent: vi.fn(),
      }),
    );

    act(() => {
      result.current.onDragOver({ over: { id: 'a' } } as unknown as DragOverEvent);
    });
    expect(result.current.overId).toBe('a');
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(onExpand).toHaveBeenCalledWith('a');

    // Повторное наведение и быстрая отмена не вызывают onExpand второй раз.
    act(() => {
      result.current.onDragOver({ over: { id: 'a' } } as unknown as DragOverEvent);
    });
    act(() => {
      result.current.onDragCancel();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(result.current.overId).toBeNull();
    expect(result.current.dragging).toBeNull();
  });
});
