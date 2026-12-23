// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskListItem } from '@nodus/contracts';

import { MobileTaskListView } from './mobile-task-list-view.js';

function makeTask(overrides: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: 'task-1',
    number: 42,
    title: 'Проверить чертёж КЖ-1',
    parentId: null,
    subtasksCount: 0,
    subtasksDone: 0,
    typeId: 'type-1',
    stage: {
      id: 'st-1',
      name: 'В работе',
      color: 'info',
      systemState: 'in_progress',
      outcome: null,
      order: 1,
    },
    project: { id: 'p-1', name: 'ЖК Северный', code: 'П-01', color: 'blue' },
    assignee: { id: 'u-1', displayName: 'Иван Петров', avatarUrl: null },
    creator: { id: 'u-2', displayName: 'Анна Сидорова', avatarUrl: null },
    deadline: '2026-12-10T15:00:00.000Z',
    spentMinutes: 90,
    commentsCount: 3,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  } as TaskListItem;
}

describe('MobileTaskListView', () => {
  afterEach(() => {
    cleanup();
  });

  it('рендерит карточки задач со стадией, проектом, временем, чатом и вызывает onOpenTask', () => {
    const onOpenTask = vi.fn();
    render(
      <MobileTaskListView
        tasks={[makeTask()]}
        isLoading={false}
        isFetchingNextPage={false}
        onOpenTask={onOpenTask}
        containerRef={createRef<HTMLDivElement>()}
        sentinelRef={createRef<HTMLDivElement>()}
      />,
    );

    expect(screen.getByText('Проверить чертёж КЖ-1')).toBeTruthy();
    expect(screen.getByText('В работе')).toBeTruthy();
    expect(screen.getByText('ЖК Северный')).toBeTruthy();
    expect(screen.getByText('1:30')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button'));
    expect(onOpenTask).toHaveBeenCalledWith('task-1');
  });

  it('показывает скелетоны при загрузке и пустое состояние при пустом списке', () => {
    const { rerender } = render(
      <MobileTaskListView
        tasks={[]}
        isLoading
        isFetchingNextPage={false}
        onOpenTask={vi.fn()}
        containerRef={createRef<HTMLDivElement>()}
        sentinelRef={createRef<HTMLDivElement>()}
      />,
    );
    expect(screen.queryByText('Нет задач')).toBeNull();

    rerender(
      <MobileTaskListView
        tasks={[]}
        isLoading={false}
        isFetchingNextPage={false}
        empty={<span>Нет задач</span>}
        onOpenTask={vi.fn()}
        containerRef={createRef<HTMLDivElement>()}
        sentinelRef={createRef<HTMLDivElement>()}
      />,
    );
    expect(screen.getByText('Нет задач')).toBeTruthy();
  });

  it('показывает состояние ошибки и кнопку «Повторить» при isError (W9-18)', () => {
    const onRetry = vi.fn();
    render(
      <MobileTaskListView
        tasks={[]}
        isLoading={false}
        isFetchingNextPage={false}
        isError
        onRetry={onRetry}
        onOpenTask={vi.fn()}
        containerRef={createRef<HTMLDivElement>()}
        sentinelRef={createRef<HTMLDivElement>()}
      />,
    );
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
