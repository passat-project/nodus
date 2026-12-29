// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  items: [] as TaskListItem[],
  fields: [] as {
    id: string;
    label: string;
    defaultVisible?: boolean;
    render: (task: TaskListItem) => React.ReactNode;
  }[],
  tableProps: null as null | {
    label?: string;
    rows: TaskListItem[];
    defs: { id: string; render: (task: TaskListItem) => React.ReactNode }[];
    ext?: { groups?: { keyOf: (task: TaskListItem) => string | number | null } };
  },
}));

const makeTask = (id: string, title: string, parentId: string | null): TaskListItem =>
  ({
    id,
    number: 1,
    title,
    parentId,
    stage: { id: 'st-1', name: 'В работе' },
    type: { id: 'tp-1', name: 'Поручение' },
    project: { id: 'pr-1', name: 'Проект 1', accessible: true },
    assignee: { id: 'u-1', displayName: 'Иванов И.' },
    decidedBy: null,
  }) as unknown as TaskListItem;

vi.mock('../api/tasks-api.js', () => ({
  useTasksPages: () => ({
    data: {
      pages: [
        {
          items: h.items,
          groups: [{ key: 'pr-1', count: h.items.length, totals: [] }],
        },
      ],
    },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));
vi.mock('../../../shared/api/projects-available.js', () => ({ projectsAvailable: () => true }));
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));
vi.mock('../../../shared/views/task-table-fields.js', () => ({
  useTaskTableFields: () => h.fields,
}));
vi.mock('../../../shared/views/list-ext/use-list-lookups.js', () => ({
  useGroupKeyLabeler: () => (_field: string, key: string | number | null) => String(key ?? ''),
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: (props: {
    rows: TaskListItem[];
    defs: { id: string; render: (task: TaskListItem) => React.ReactNode }[];
    ext?: { groups?: { keyOf: (task: TaskListItem) => string | number | null } };
  }) => {
    h.tableProps = props;
    return null;
  },
}));

import { TasksExtTable } from './tasks-ext-table.js';

afterEach(cleanup);

describe('TasksExtTable — иерархия подзадач при группировке (#1926)', () => {
  it('передаёт строки в DFS-порядке внутри группы и показывает раскрытие/сворачивание ветки', () => {
    h.items = [
      makeTask('child-1', 'Подзадача 1', 'parent'),
      makeTask('parent', 'Родитель', null),
      makeTask('other', 'Другая задача', null),
      makeTask('child-2', 'Подзадача 2', 'parent'),
    ];
    h.fields = [
      { id: 'number', label: 'Номер', render: (task) => <span>{task.number}</span> },
      {
        id: 'title',
        label: 'Тема',
        render: (task) => <span>{task.title}</span>,
      },
    ];
    h.tableProps = null;
    render(
      <TasksExtTable
        mode="all_mine"
        extParams={{ filter: [], sort: [], group: { field: 'project' }, totals: [] }}
        ext={
          {
            params: { filter: [], sort: [], totals: [] },
            sort: [],
            totals: [],
            cycleColumnSort: vi.fn(),
          } as never
        }
        filter={{ defs: [], state: {}, query: '' }}
      />,
    );
    const props = h.tableProps!;
    expect(props.label).toBe('Задачи');
    expect(props.rows.map((row) => row.id)).toEqual(['parent', 'child-1', 'child-2', 'other']);
    expect(props.ext?.groups?.keyOf(props.rows[0]!)).toBe('pr-1');

    const titleDef = props.defs.find((def) => def.id === 'title')!;
    const parentTitle = render(<>{titleDef.render(props.rows[0]!)}</>);
    const collapseButton = screen.getByRole('button', { name: 'Свернуть подзадачи' });
    expect(collapseButton.getAttribute('aria-expanded')).toBe('true');
    // Клик по кнопке сворачивает ветку (и не открывает карточку).
    fireEvent.click(collapseButton);
    expect(h.tableProps!.rows.map((row) => row.id)).toEqual(['parent', 'other']);
    // У свёрнутого родителя — кнопка «развернуть» и счётчик +2.
    parentTitle.unmount();
    render(
      <>{h.tableProps!.defs.find((def) => def.id === 'title')!.render(h.tableProps!.rows[0]!)}</>,
    );
    expect(screen.getByRole('button', { name: 'Развернуть подзадачи' })).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Развернуть подзадачи' }));
    expect(h.tableProps!.rows.map((row) => row.id)).toEqual([
      'parent',
      'child-1',
      'child-2',
      'other',
    ]);
  });

  it('без группировки строки и колонки не оборачиваются деревом', () => {
    h.items = [makeTask('parent', 'Родитель', null), makeTask('child', 'Подзадача', 'parent')];
    h.fields = [{ id: 'title', label: 'Тема', render: (task) => <span>{task.title}</span> }];
    h.tableProps = null;
    render(
      <TasksExtTable
        mode="all_mine"
        extParams={{ filter: [], sort: [], totals: [] }}
        ext={
          {
            params: { filter: [], sort: [], totals: [] },
            sort: [],
            totals: [],
            cycleColumnSort: vi.fn(),
          } as never
        }
        filter={{ defs: [], state: {}, query: '' }}
      />,
    );
    expect(h.tableProps!.rows.map((row) => row.id)).toEqual(['parent', 'child']);
    expect(h.tableProps!.defs).toBe(h.fields);
  });
});
