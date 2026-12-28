// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages, ui, type TaskDetail, type TaskListItem } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  fetchAllProjectMemberIds: vi.fn(),
  pickerItems: [] as TaskListItem[],
  pickerError: false,
  relationsItems: [] as Array<Record<string, unknown>>,
  relationsError: null as unknown,
  reparentMutate: vi.fn(),
  attachMutate: vi.fn(),
  addRelationsMutate: vi.fn(),
  removeRelationMutate: vi.fn(),
}));

vi.mock('../../../shared/api/projects-list.js', () => ({
  projectsKeys: { memberIds: (id: string) => ['projects', id, 'members'] },
  fetchAllProjectMemberIds: mocks.fetchAllProjectMemberIds,
}));

vi.mock('../../../shared/tasks/quick-create.js', () => ({
  useQuickCreate: () => ({ run: vi.fn() }),
}));

vi.mock('../api/task-hierarchy-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/task-hierarchy-api.js')>();
  return {
    ...actual,
    useTaskPickerSearch: () => ({
      data: { items: mocks.pickerItems, nextCursor: null },
      isLoading: false,
      isError: mocks.pickerError,
    }),
    useReparentTask: (opts?: {
      onSuccess?: (v: { taskId: string; nextParentId: string | null }) => void;
    }) => ({
      isPending: false,
      mutate: (vars: {
        taskId: string;
        parentId: string | null;
        previousParentId?: string | null;
      }) => {
        mocks.reparentMutate(vars);
        opts?.onSuccess?.({ taskId: vars.taskId, nextParentId: vars.parentId });
      },
    }),
    useAttachSubtasks: () => ({
      isPending: false,
      mutate: (ids: string[], opts?: { onSuccess?: () => void }) => {
        mocks.attachMutate(ids);
        opts?.onSuccess?.();
      },
    }),
    useAddTaskRelations: () => ({
      isPending: false,
      mutate: (vars: { toTaskIds: string[]; kind: string }, opts?: { onSuccess?: () => void }) => {
        mocks.addRelationsMutate(vars);
        opts?.onSuccess?.();
      },
    }),
    useRemoveTaskRelation: () => ({
      isPending: false,
      mutate: mocks.removeRelationMutate,
    }),
  };
});

vi.mock('../api/tasks-api.js', () => ({
  useTaskRelations: () => ({
    data: { items: mocks.relationsItems, nextCursor: null },
    isLoading: false,
    error: mocks.relationsError,
  }),
}));

import { ApiError } from '../../../shared/api-client.js';
import { TaskBranchRelationsTab } from './task-branch-parts.js';
import { TaskParentField } from './task-parent-field.js';
import { TaskPickerDialog } from './task-picker-dialog.js';
import {
  resolveReparentConfirmation,
  TaskReparentConfirmDialog,
} from './task-reparent-confirm-dialog.js';
import { TaskSubtasks } from './task-subtasks.js';

function renderWithQuery(el: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { qc, ...render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>) };
}

const makeTask = (overrides: Record<string, unknown> = {}): TaskDetail =>
  ({
    id: 't-1',
    number: 10,
    title: 'Текущая',
    parentId: null,
    parentNumber: null,
    parentTitle: null,
    deadline: null,
    project: { id: 'p-1', name: 'Проект А', color: 'info', visibility: 'open', accessible: true },
    stage: { id: 's-1', name: 'В работе', color: 'info', systemState: 'active', order: 1 },
    creator: { id: 'u-1', displayName: 'Иван Петров Сидорович', avatarUrl: null },
    assignee: { id: 'u-2', displayName: 'Анна Смирнова Ивановна', avatarUrl: null },
    participants: [{ id: 'u-3', displayName: 'Олег Кузнецов', avatarUrl: null }],
    observers: [],
    subtasks: [],
    access: { canEdit: true },
    ...overrides,
  }) as unknown as TaskDetail;

const makeListItem = (
  id: string,
  number: number,
  title: string,
  project: TaskListItem['project'] = {
    id: 'p-1',
    code: null,
    name: 'Проект А',
    color: 'blue',
    visibility: 'open',
  },
): TaskListItem =>
  ({
    id,
    number,
    title,
    type: {
      id: 'tp-1',
      code: 'default',
      name: 'Задача',
      category: 'task',
      icon: 'star',
      color: 'info',
    },
    stage: { id: 's-a', name: 'В работе', color: 'info', systemState: 'active', order: 1 },
    project,
    assignee: { id: 'u-1', displayName: 'Иван Петров', avatarUrl: null },
  }) as unknown as TaskListItem;

afterEach(() => {
  cleanup();
  mocks.fetchAllProjectMemberIds.mockReset();
  mocks.pickerItems = [];
  mocks.pickerError = false;
  mocks.relationsItems = [];
  mocks.relationsError = null;
  mocks.reparentMutate.mockReset();
  mocks.attachMutate.mockReset();
  mocks.addRelationsMutate.mockReset();
  mocks.removeRelationMutate.mockReset();
});

describe('resolveReparentConfirmation и TaskReparentConfirmDialog (#1965)', () => {
  it('возвращает null в том же проекте и список внешних участников при переносе в закрытый проект', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const task = makeTask({ subtasks: [{ id: 'sub-1' }] });

    expect(
      await resolveReparentConfirmation({
        queryClient: qc,
        task,
        targetParent: { id: 'p-same', project: task.project },
      }),
    ).toBeNull();

    mocks.fetchAllProjectMemberIds.mockResolvedValueOnce(['u-1']);
    const move = await resolveReparentConfirmation({
      queryClient: qc,
      task,
      targetParent: {
        id: 'p-secret',
        project: { id: 'p-2', code: null, name: 'Секретный', color: 'pink', visibility: 'secret' },
      },
    });
    expect(move).toEqual(
      expect.objectContaining({
        taskId: 't-1',
        hasSubtasks: true,
        externalNames: ['Анна Смирнова', 'Олег Кузнецов'],
      }),
    );

    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<TaskReparentConfirmDialog pending={move} onCancel={onCancel} onConfirm={onConfirm} />);
    expect(screen.getByText(/Секретный/)).toBeTruthy();
    expect(screen.getByText(/Анна Смирнова, Олег Кузнецов/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.reparentMoveConfirm }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('показывает сообщение «без проекта», если новый родитель без проекта', () => {
    render(
      <TaskReparentConfirmDialog
        pending={{
          taskId: 't-1',
          previousParentId: null,
          targetParent: { id: 'p-none', project: null },
          hasSubtasks: false,
          externalNames: [],
        }}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.tasks.hierarchy.reparentMoveToNoProject)).toBeTruthy();
  });
});

describe('TaskParentField, TaskSubtasks, TaskPickerDialog и TaskBranchRelationsTab (#1965)', () => {
  it('TaskParentField открывает пикер и запрашивает подтверждение при выборе родителя из другого проекта', async () => {
    mocks.pickerItems = [
      makeListItem('t-other', 77, 'Чужой родитель', {
        id: 'p-2',
        code: null,
        name: 'Другой проект',
        color: 'green',
        visibility: 'open',
      }),
    ];
    renderWithQuery(<TaskParentField task={makeTask()} />);

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.parentPick }));
    fireEvent.click(screen.getByText('Чужой родитель'));

    await waitFor(() =>
      expect(screen.getByText(ui.tasks.hierarchy.reparentMoveTitle)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.reparentMoveConfirm }));
    expect(mocks.reparentMutate).toHaveBeenCalledWith({
      taskId: 't-1',
      parentId: 't-other',
      previousParentId: null,
    });
  });

  it('TaskSubtasks привязывает существующую подзадачу и открепляет открытую подзадачу', () => {
    mocks.pickerItems = [makeListItem('t-free', 33, 'Свободная задача')];
    const task = makeTask({
      subtasks: [
        {
          id: 'sub-1',
          number: 11,
          title: 'Активная подзадача',
          deadline: null,
          assignee: null,
          stage: { name: 'В работе', color: 'info', systemState: 'active', outcome: null },
        },
      ],
    });
    renderWithQuery(<TaskSubtasks task={task} onOpen={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.subtaskAttachExisting }));
    fireEvent.click(screen.getByText('Свободная задача'));
    fireEvent.click(screen.getByRole('button', { name: /Привязать \(1\)/ }));
    expect(mocks.attachMutate).toHaveBeenCalledWith(['t-free']);

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.subtaskDetach }));
    expect(mocks.reparentMutate).toHaveBeenCalledWith({
      taskId: 'sub-1',
      parentId: null,
      previousParentId: 't-1',
    });
  });

  it('TaskPickerDialog отображает ошибку и пустое состояние, а TaskBranchRelationsTab работает с 403 и связями', () => {
    mocks.pickerError = true;
    const { rerender } = renderWithQuery(
      <TaskPickerDialog open onOpenChange={vi.fn()} title="Выбор" mode="single" />,
    );
    expect(screen.getByText(ui.tasks.hierarchy.pickerErrorTitle)).toBeTruthy();

    mocks.pickerError = false;
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <TaskPickerDialog open onOpenChange={vi.fn()} title="Выбор" mode="single" projectId="p-1" />
      </QueryClientProvider>,
    );
    expect(screen.getByText(ui.tasks.hierarchy.pickerEmptyTitle)).toBeTruthy();
    fireEvent.click(screen.getByText(ui.tasks.hierarchy.pickerCurrentProject));
    cleanup();

    mocks.relationsError = new ApiError('FORBIDDEN', 'Forbidden', 403);
    renderWithQuery(<TaskBranchRelationsTab currentId="t-1" onNavigate={vi.fn()} />);
    expect(screen.getByText(errorMessages[ErrorCode.NOT_FOUND])).toBeTruthy();
    cleanup();

    mocks.relationsError = null;
    mocks.relationsItems = [
      {
        id: 'r-1',
        kind: 'blocks',
        direction: 'out',
        task: {
          id: 't-9',
          number: 9,
          title: 'Зависимая',
          stage: { id: 's-1', name: 'В работе', color: 'info', systemState: 'active', order: 1 },
        },
      },
    ];
    const onNavigate = vi.fn();
    renderWithQuery(
      <TaskBranchRelationsTab currentId="t-1" currentTask={makeTask()} onNavigate={onNavigate} />,
    );
    fireEvent.click(screen.getByText('Зависимая'));
    expect(onNavigate).toHaveBeenCalledWith('t-9');
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.hierarchy.relationRemove }));
    expect(mocks.removeRelationMutate).toHaveBeenCalledWith({
      relationId: 'r-1',
      otherTaskId: 't-9',
    });
  });
});
