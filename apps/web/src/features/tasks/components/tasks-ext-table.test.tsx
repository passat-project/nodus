// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

import { buildTaskGroupNames, TasksExtTable } from './tasks-ext-table.js';

const labelerSpy = vi.fn();
const sampleTask = {
  id: 't-1',
  number: 42,
  title: 'Проверка проекта',
  stage: { id: 'st-1', name: 'В работе' },
  type: { id: 'tp-1', name: 'Поручение' },
  project: { id: 'pr-secret', name: 'Закрытый ЖК', accessible: false },
  assignee: { id: 'u-1', displayName: 'Иванов И.' },
  decidedBy: { id: 'u-2', displayName: 'Петров П.' },
} as unknown as TaskListItem;

vi.mock('../api/tasks-api.js', () => ({
  useTasksPages: () => ({
    data: {
      pages: [{ items: [sampleTask], groups: [{ key: 'pr-secret', count: 1, totals: [] }] }],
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
  useTaskTableFields: () => [],
}));
vi.mock('../../../shared/views/list-ext/use-list-lookups.js', () => ({
  useGroupKeyLabeler: (...args: unknown[]) => {
    labelerSpy(...args);
    return (_field: string, key: string | number | null) => String(key ?? '');
  },
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: () => null,
}));

describe('TasksExtTable — подписи групп по проекту и полные дефы фильтров', () => {
  beforeEach(() => {
    labelerSpy.mockClear();
  });

  it('собирает имена проекта, стадии, типа, исполнителя и решающего из загруженных строк', () => {
    const emptyTask = {
      ...sampleTask,
      id: 't-2',
      project: null,
      assignee: null,
      decidedBy: null,
    } as unknown as TaskListItem;
    const names = buildTaskGroupNames([sampleTask, emptyTask]);
    expect(names.get('pr-secret')).toBe('Закрытый ЖК');
    expect(names.get('st-1')).toBe('В работе');
    expect(names.get('tp-1')).toBe('Поручение');
    expect(names.get('u-1')).toBe('Иванов И.');
    expect(names.get('u-2')).toBe('Петров П.');
  });

  it('передаёт rowNames и optionsByField из lookupDefs (а не урезанного filter.defs)', () => {
    const lookupDefs = [
      { id: 'cf.1111', options: [{ value: 'pr-cf', label: 'Проект из атрибута' }] },
    ];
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
        lookupDefs={lookupDefs}
      />,
    );

    expect(labelerSpy).toHaveBeenCalledTimes(1);
    const sources = labelerSpy.mock.calls[0]?.[2] as {
      rowNames: Map<string, string>;
      optionsByField: Map<string, { value: string; label: string }[]>;
    };
    expect(sources.rowNames.get('pr-secret')).toBe('Закрытый ЖК');
    expect(sources.optionsByField.get('cf.1111')).toEqual([
      { value: 'pr-cf', label: 'Проект из атрибута' },
    ]);
  });
});
