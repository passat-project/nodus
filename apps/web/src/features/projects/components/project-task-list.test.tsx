// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  isMobile: true,
  openCard: vi.fn(),
  fetchNextPage: vi.fn(),
}));

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => h.openCard,
}));
vi.mock('../api/projects-api.js', () => ({
  useProjectTaskPages: () => ({
    data: { pages: [{ items: [{ id: 't-1', title: 'Задача проекта' }] }] },
    isLoading: false,
    hasNextPage: true,
    isFetchingNextPage: false,
    fetchNextPage: h.fetchNextPage,
  }),
}));
vi.mock('../../../shared/views/task-table-fields.js', () => ({
  useTaskTableFields: () => [],
}));
vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useFilteredList: (items: TaskListItem[]) => items,
}));
vi.mock('../../../shared/views/use-infinite-sentinel.js', () => ({
  useInfiniteSentinel: (_c: unknown, _s: unknown, opts: { onLoadMore: () => void }) => {
    opts.onLoadMore();
  },
}));
vi.mock('../../../shared/tasks/mobile-task-list-view.js', () => ({
  MobileTaskListView: ({
    tasks,
    onOpenTask,
  }: {
    tasks: TaskListItem[];
    onOpenTask: (id: string) => void;
  }) => (
    <div data-testid="mobile-project-tasks">
      {tasks.map((t) => (
        <button key={t.id} type="button" onClick={() => onOpenTask(t.id)}>
          {t.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: () => <div data-testid="desktop-project-tasks" />,
}));

import { ProjectTaskList } from './project-task-list.js';

/** Тесты переключения мобильного и десктопного списка задач проекта (#1283). */
describe('ProjectTaskList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.isMobile = true;
  });
  afterEach(cleanup);

  it('на мобильном рендерит MobileTaskListView и открывает карточку задачи', () => {
    render(<ProjectTaskList projectId="pr-1" />);
    expect(screen.getByTestId('mobile-project-tasks')).toBeTruthy();
    expect(h.fetchNextPage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Задача проекта' }));
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'task', id: 't-1' });
  });

  it('на десктопе сохраняет канонический DataTable', () => {
    h.isMobile = false;
    render(<ProjectTaskList projectId="pr-1" />);
    expect(screen.getByTestId('desktop-project-tasks')).toBeTruthy();
  });
});
