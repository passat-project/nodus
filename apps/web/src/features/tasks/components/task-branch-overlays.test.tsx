// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskBranchNode, type TaskDetail, type TaskListItem } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  pickerItems: [] as TaskListItem[],
}));

vi.mock('../api/task-hierarchy-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/task-hierarchy-api.js')>();
  return {
    ...actual,
    useTaskPickerSearch: () => ({
      data: { items: mocks.pickerItems, nextCursor: null },
      isLoading: false,
      isError: false,
    }),
  };
});

import { TaskBranchOverlays } from './task-branch-overlays.js';

const CURRENT_TASK = {
  id: 't-1',
  number: 10,
  title: 'Текущая',
  parentId: null,
  project: {
    id: 'p-1',
    code: null,
    name: 'Проект А',
    color: 'blue',
    visibility: 'open',
    accessible: true,
  },
  creator: { id: 'u-1', displayName: 'Иван Петров', avatarUrl: null },
  assignee: null,
  participants: [],
  observers: [],
  subtasks: [],
} as unknown as TaskDetail;

const NODE: TaskBranchNode = {
  id: 't-1',
  number: 10,
  title: 'Текущая',
  hidden: false,
  systemState: 'active',
  stageColor: 'info',
  stageName: 'В работе',
  children: [],
};

afterEach(() => {
  cleanup();
  mocks.pickerItems = [];
});

describe('TaskBranchOverlays (#1965)', () => {
  it('запрашивает подтверждение при кросс-проектной смене родителя и привязке подзадач', async () => {
    mocks.pickerItems = [
      {
        id: 't-other',
        number: 77,
        title: 'Другая задача',
        type: {
          id: 'tp-1',
          code: 'default',
          name: 'Задача',
          category: 'task',
          icon: 'star',
          color: 'info',
        },
        stage: { id: 's-a', name: 'В работе', color: 'info', systemState: 'active', order: 1 },
        project: { id: 'p-2', code: null, name: 'Проект Б', color: 'green', visibility: 'open' },
        assignee: null,
      } as unknown as TaskListItem,
    ];
    const onClose = vi.fn();
    const onReparent = vi.fn((_vars: unknown, onDone?: () => void) => onDone?.());
    const onAttach = vi.fn((_ids: unknown, onDone?: () => void) => onDone?.());
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <TaskBranchOverlays
          picker={{ kind: 'reparent', targetNode: NODE, previousParentId: null }}
          currentTask={CURRENT_TASK}
          excludeIds={new Set()}
          reparentPending={false}
          attachPending={false}
          onClosePicker={onClose}
          onReparent={onReparent}
          onAttach={onAttach}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('Другая задача'));
    await waitFor(() =>
      expect(screen.getByText(ui.tasks.hierarchy.reparentMoveTitle)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.reparentMoveConfirm }));
    expect(onReparent).toHaveBeenCalledWith(
      { taskId: 't-1', parentId: 't-other', previousParentId: null },
      expect.any(Function),
    );
    cleanup();

    render(
      <QueryClientProvider client={qc}>
        <TaskBranchOverlays
          picker={{ kind: 'attach', targetNode: NODE }}
          currentTask={CURRENT_TASK}
          excludeIds={new Set()}
          reparentPending={false}
          attachPending={false}
          onClosePicker={onClose}
          onReparent={onReparent}
          onAttach={onAttach}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('Другая задача'));
    fireEvent.click(screen.getByRole('button', { name: /Привязать \(1\)/ }));
    await waitFor(() =>
      expect(screen.getByText(ui.tasks.hierarchy.reparentMoveTitle)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.reparentMoveConfirm }));
    expect(onAttach).toHaveBeenCalledWith(['t-other'], expect.any(Function));
  });
});
