// @vitest-environment jsdom
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  taskHierarchyStrings,
  type TaskBranchNode,
  type TaskDetail,
  type TaskListItem,
} from '@nodus/contracts';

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

import { TaskBranchOverlays, type ActiveBranchPicker } from './task-branch-overlays.js';

const CURRENT_TASK = {
  id: 't-current',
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

const OTHER_NODE: TaskBranchNode = {
  id: 't-branch-sibling',
  number: 15,
  title: 'Соседний узел ветки',
  hidden: false,
  systemState: 'active',
  stageColor: 'info',
  stageName: 'В работе',
  children: [],
};

const OTHER_PROJECT_TASK = {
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
} as unknown as TaskListItem;

afterEach(() => {
  cleanup();
  mocks.pickerItems = [];
});

/** Обёртка с реальным сбросом `picker` при `onClosePicker` (регрессия привязки к не-текущему узлу). */
function Harness({
  initialPicker,
  onReparent,
  onAttach,
}: {
  initialPicker: ActiveBranchPicker;
  onReparent: (
    vars: { taskId: string; parentId: string; previousParentId: string | null },
    onDone?: () => void,
  ) => void;
  onAttach: (targetParentId: string, taskIds: string[], onDone: () => void) => void;
}) {
  const [picker, setPicker] = useState<ActiveBranchPicker | null>(initialPicker);
  return (
    <TaskBranchOverlays
      picker={picker}
      currentTask={CURRENT_TASK}
      excludeIds={new Set()}
      reparentPending={false}
      attachPending={false}
      onClosePicker={() => setPicker(null)}
      onReparent={onReparent}
      onAttach={onAttach}
    />
  );
}

describe('TaskBranchOverlays (#1965)', () => {
  it('при кросс-проектной привязке к не-текущему узлу сохраняет его targetParentId после закрытия пикера', async () => {
    mocks.pickerItems = [OTHER_PROJECT_TASK];
    const onReparent = vi.fn((_vars: unknown, onDone?: () => void) => onDone?.());
    const onAttach = vi.fn((_pid: string, _ids: string[], onDone: () => void) => onDone());
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <Harness
          initialPicker={{ kind: 'reparent', targetNode: OTHER_NODE, previousParentId: null }}
          onReparent={onReparent}
          onAttach={onAttach}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('Другая задача'));
    await waitFor(() =>
      expect(screen.getByText(taskHierarchyStrings.reparentMoveTitle)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: taskHierarchyStrings.reparentMoveConfirm }));
    expect(onReparent).toHaveBeenCalledWith(
      { taskId: 't-branch-sibling', parentId: 't-other', previousParentId: null },
      expect.any(Function),
    );
    cleanup();

    render(
      <QueryClientProvider client={qc}>
        <Harness
          initialPicker={{ kind: 'attach', targetNode: OTHER_NODE }}
          onReparent={onReparent}
          onAttach={onAttach}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('Другая задача'));
    fireEvent.click(screen.getByRole('button', { name: /Привязать \(1\)/ }));
    await waitFor(() =>
      expect(screen.getByText(taskHierarchyStrings.reparentMoveTitle)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: taskHierarchyStrings.reparentMoveConfirm }));
    // Проверяем, что привязка ушла именно к `t-branch-sibling`, а НЕ к `t-current`.
    expect(onAttach).toHaveBeenCalledWith('t-branch-sibling', ['t-other'], expect.any(Function));
  });
});
