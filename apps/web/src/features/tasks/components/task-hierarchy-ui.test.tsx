// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  taskHierarchyStrings,
  TASK_EVENTS,
  type TaskDetail,
  type TaskListItem,
} from '@nodus/contracts';

const mockApi = vi.hoisted(() => ({
  pickerItems: [] as TaskListItem[],
  relationsItems: [] as Array<Record<string, unknown>>,
  reparentMutate: vi.fn(),
  addRelationsMutate: vi.fn(),
  removeRelationMutate: vi.fn(),
}));

vi.mock('../api/task-hierarchy-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/task-hierarchy-api.js')>();
  return {
    ...actual,
    useTaskPickerSearch: () => ({
      data: { items: mockApi.pickerItems, nextCursor: null },
      isLoading: false,
      isError: false,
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
        mockApi.reparentMutate(vars);
        opts?.onSuccess?.({ taskId: vars.taskId, nextParentId: vars.parentId });
      },
    }),
    useAddTaskRelations: () => ({
      isPending: false,
      mutate: mockApi.addRelationsMutate,
    }),
    useRemoveTaskRelation: () => ({
      isPending: false,
      mutate: mockApi.removeRelationMutate,
    }),
  };
});

vi.mock('../api/tasks-api.js', () => ({
  useTaskRelations: () => ({
    data: { items: mockApi.relationsItems, nextCursor: null },
    isLoading: false,
    error: null,
  }),
}));

import { collectTaskTreeIds, relationKindLabel } from '../api/task-hierarchy-api.js';
import { actionHistoryRows } from '../lib/task-history-rows.js';
import { TaskParentField } from './task-parent-field.js';
import { TaskPickerDialog } from './task-picker-dialog.js';
import { TaskRelations } from './task-relations.js';

function renderWithQuery(el: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}

const makeTask = (overrides: Record<string, unknown> = {}): TaskDetail =>
  ({
    id: 't-1',
    number: 10,
    title: 'Текущая задача',
    parentId: null,
    parentNumber: null,
    parentTitle: null,
    project: { id: 'p-1', name: 'Проект А', color: 'info', visibility: 'open', accessible: true },
    stage: { id: 's-1', name: 'В работе', color: 'info', systemState: 'active', order: 1 },
    creator: { id: 'u-1', displayName: 'Иван Иванов', avatarUrl: null },
    assignee: { id: 'u-1', displayName: 'Иван Иванов', avatarUrl: null },
    participants: [],
    observers: [],
    subtasks: [],
    access: { canEdit: true },
    ...overrides,
  }) as unknown as TaskDetail;

const makeListItem = (id: string, number: number, title: string, closed = false): TaskListItem =>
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
    stage: {
      id: closed ? 's-c' : 's-a',
      name: closed ? 'Завершена' : 'В работе',
      color: closed ? 'success' : 'info',
      systemState: closed ? 'closed' : 'active',
      order: 1,
    },
    project: { id: 'p-1', name: 'Проект А', color: 'info', visibility: 'open' },
    assignee: { id: 'u-1', displayName: 'Иван Иванов', avatarUrl: null },
  }) as unknown as TaskListItem;

afterEach(() => {
  cleanup();
  mockApi.pickerItems = [];
  mockApi.relationsItems = [];
  mockApi.reparentMutate.mockClear();
  mockApi.addRelationsMutate.mockClear();
  mockApi.removeRelationMutate.mockClear();
});

describe('TaskParentField (#1965)', () => {
  it('показывает ссылку на родителя, открывает переход заменой и открепляет по крестику через подтверждение', () => {
    const onOpenTask = vi.fn();
    const onReparented = vi.fn();
    renderWithQuery(
      <TaskParentField
        task={makeTask({ parentId: 't-parent', parentNumber: 5, parentTitle: 'Главная задача' })}
        onOpenTask={onOpenTask}
        onReparented={onReparented}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /№ 5 · Главная задача/ }));
    expect(onOpenTask).toHaveBeenCalledWith('t-parent');

    fireEvent.click(screen.getByRole('button', { name: taskHierarchyStrings.parentDetach }));
    // Случайный клик по крестику запрашивает подтверждение перед откреплением (#2068).
    expect(mockApi.reparentMutate).not.toHaveBeenCalled();
    expect(screen.getByText(taskHierarchyStrings.detachParentTitle)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: taskHierarchyStrings.detachParentConfirm }));
    expect(mockApi.reparentMutate).toHaveBeenCalledWith({
      taskId: 't-1',
      parentId: null,
      previousParentId: 't-parent',
    });
    expect(onReparented).toHaveBeenCalledTimes(1);
  });

  it('у закрытой задачи скрывает кнопки смены и открепления родителя', () => {
    renderWithQuery(
      <TaskParentField
        task={makeTask({
          parentId: 't-parent',
          parentNumber: 5,
          parentTitle: 'Главная задача',
          stage: {
            id: 's-c',
            name: 'Завершена',
            color: 'success',
            systemState: 'closed',
            order: 2,
          },
        })}
      />,
    );

    expect(screen.queryByRole('button', { name: taskHierarchyStrings.parentChange })).toBeNull();
    expect(screen.queryByRole('button', { name: taskHierarchyStrings.parentDetach })).toBeNull();
  });
});

describe('TaskPickerDialog (#1965)', () => {
  it('фильтрует исключённые и закрытые задачи и передаёт мультивыбор с типом связи', () => {
    mockApi.pickerItems = [
      makeListItem('t-self', 1, 'Текущая'),
      makeListItem('t-closed', 2, 'Закрытая', true),
      makeListItem('t-ok', 3, 'Открытая цель'),
    ];
    const onPickMultiple = vi.fn();
    renderWithQuery(
      <TaskPickerDialog
        open
        onOpenChange={vi.fn()}
        title="Выбор"
        mode="multiple"
        excludeIds={new Set(['t-self'])}
        excludeClosed
        showRelationKind
        onPickMultiple={onPickMultiple}
      />,
    );

    expect(screen.queryByText('Текущая')).toBeNull();
    expect(screen.queryByText('Закрытая')).toBeNull();
    expect(screen.getByText('Открытая цель')).toBeTruthy();

    fireEvent.click(screen.getByText('Открытая цель'));
    fireEvent.click(screen.getByRole('button', { name: /Привязать \(1\)/ }));
    expect(onPickMultiple).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 't-ok' })],
      'relates',
    );
  });
});

describe('TaskRelations (#1965)', () => {
  it('рендерит связанные задачи, открывает по клику и удаляет по кнопке «Отвязать»', () => {
    mockApi.relationsItems = [
      {
        id: 'rel-1',
        kind: 'blocks',
        direction: 'out',
        task: {
          id: 't-2',
          number: 22,
          title: 'Связанная задача',
          assignee: null,
          stage: { id: 's-1', name: 'В работе', color: 'info', systemState: 'active', order: 1 },
        },
      },
    ];
    const onOpen = vi.fn();
    renderWithQuery(<TaskRelations task={makeTask()} onOpen={onOpen} />);

    expect(screen.getByText(taskHierarchyStrings.relationKinds.blocks)).toBeTruthy();
    fireEvent.click(screen.getByText('Связанная задача'));
    expect(onOpen).toHaveBeenCalledWith('t-2');

    fireEvent.click(screen.getByRole('button', { name: taskHierarchyStrings.relationRemove }));
    expect(mockApi.removeRelationMutate).toHaveBeenCalledWith({
      relationId: 'rel-1',
      otherTaskId: 't-2',
    });
  });
});

describe('Хелперы иерархии и история (#1965)', () => {
  it('collectTaskTreeIds корректно находит предков и потомков, relationKindLabel учитывает направление', () => {
    const root = {
      id: 'r',
      children: [{ id: 'a', children: [{ id: 'b', children: [] }] }],
    };
    const { ancestors, descendants } = collectTaskTreeIds(root, 'a');
    expect([...ancestors]).toEqual(['r']);
    expect([...descendants]).toEqual(['b']);
    expect(relationKindLabel('blocks', 'in')).toBe(taskHierarchyStrings.relationKinds.blockedBy);
    expect(relationKindLabel('precedes', 'in')).toBe(taskHierarchyStrings.relationKinds.follows);
  });

  it('actionHistoryRows форматирует смену/открепление родителя и добавление связи', () => {
    const rows = actionHistoryRows([
      {
        id: 'h1',
        type: TASK_EVENTS.UPDATED,
        actor: { id: 'u1', displayName: 'Алиса', avatarUrl: null },
        payload: {
          fields: ['parentId'],
          parentId: 'p2',
          previousParentId: 'p1',
          parentRef: { id: 'p2', number: 12, title: 'Новая главная' },
        },
        createdAt: '2026-12-28T10:00:00Z',
      },
      {
        id: 'h2',
        type: TASK_EVENTS.UPDATED,
        actor: { id: 'u1', displayName: 'Алиса', avatarUrl: null },
        payload: {
          fields: ['parentId'],
          parentId: null,
          previousParentId: 'p2',
          previousParentRef: { id: 'p2', number: 12, title: 'Новая главная' },
        },
        createdAt: '2026-12-28T10:01:00Z',
      },
      {
        id: 'h3',
        type: TASK_EVENTS.RELATION_CHANGED,
        actor: { id: 'u1', displayName: 'Алиса', avatarUrl: null },
        payload: {
          action: 'added',
          kind: 'blocks',
          direction: 'in',
          relatedTaskRef: { id: 't9', number: 9, title: 'Смежная' },
        },
        createdAt: '2026-12-28T10:02:00Z',
      },
      {
        id: 'h4',
        type: TASK_EVENTS.UPDATED,
        actor: { id: 'u1', displayName: 'Алиса', avatarUrl: null },
        payload: { fields: ['parentId'], previousParentId: 'p1' },
        createdAt: '2026-12-28T10:03:00Z',
      },
    ]);

    expect(rows.map((r) => r.text)).toEqual([
      `${taskHierarchyStrings.historyParentChanged} № 12 · Новая главная`,
      `${taskHierarchyStrings.historyParentDetached} № 12 · Новая главная`,
      `${taskHierarchyStrings.historyRelationAdded} (${taskHierarchyStrings.relationKinds.blockedBy}): № 9 · Смежная`,
      taskHierarchyStrings.historyParentChangedHidden,
    ]);
  });
});
