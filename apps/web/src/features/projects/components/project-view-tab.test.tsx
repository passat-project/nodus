// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedView } from '@nodus/contracts';

const taskPagesSpy = vi.fn();

vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
  customFieldValuesOf: () => ({}),
}));
vi.mock('../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('../../../shared/api/project-structure.js', () => ({
  useProjectStructure: () => ({ data: { nodes: [] } }),
}));
vi.mock('../../../shared/views/list-ext/saved-views-api.js', () => ({
  useCreateSavedView: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateSavedView: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteSavedView: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../shared/views/list-ext/use-list-export-action.js', () => ({
  useListExportAction: () => vi.fn(),
}));
vi.mock('../../../shared/views/list-ext/use-list-lookups.js', () => ({
  useGroupKeyLabeler: () => () => '',
}));
vi.mock('../../../shared/views/task-table-fields.js', () => ({
  useTaskTableFields: () => [{ id: 'title', label: 'Название', defaultVisible: true }],
}));
vi.mock('../../../shared/views/letter-table-fields.js', () => ({
  useLetterTableFields: () => [],
}));
vi.mock('../../../shared/views/folder-table-fields.js', () => ({
  useFolderTableFields: () => [],
}));
vi.mock('../../../shared/views/task-filter-fields.js', async () => {
  const actual = await vi.importActual<
    typeof import('../../../shared/views/task-filter-fields.js')
  >('../../../shared/views/task-filter-fields.js');
  return {
    ...actual,
    useTaskFilterDefs: () => [
      { id: 'scope', label: 'Область', type: 'select', options: [], match: () => true },
      { id: 'role', label: 'Роль', type: 'select', options: [], match: () => true },
      { id: 'overdue', label: 'Просроченные', type: 'select', options: [], match: () => true },
      { id: 'status', label: 'Статус', type: 'select', options: [], match: () => true },
    ],
  };
});
vi.mock('../lib/view-tab-filter-defs.js', () => ({
  useFilterDefsOfEntity: () => [
    { id: 'scope', label: 'Область', type: 'select', options: [], match: () => true },
    { id: 'role', label: 'Роль', type: 'select', options: [], match: () => true },
    { id: 'overdue', label: 'Просроченные', type: 'select', options: [], match: () => true },
    { id: 'status', label: 'Статус', type: 'select', options: [], match: () => true },
  ],
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: () => <div data-testid="project-view-table" />,
}));
vi.mock('../../../shared/views/view-settings.js', () => ({
  ViewSettings: () => null,
}));
vi.mock('../../../shared/views/list-toolbar.js', () => ({
  ListToolbar: ({
    toolbar,
    builtinPresets,
  }: {
    toolbar: { applyPreset: (id: string, state: Record<string, unknown>) => void };
    builtinPresets?: { id: string; name: string; state: Record<string, unknown> }[];
  }) => (
    <div>
      {(builtinPresets ?? []).map((p) => (
        <button key={p.id} type="button" onClick={() => toolbar.applyPreset(p.id, p.state)}>
          {p.name}
        </button>
      ))}
    </div>
  ),
}));
vi.mock('./project-add-list-tab-dialog.js', () => ({
  ProjectAddListTabDialog: () => null,
}));
vi.mock('./project-view-tab-menu.js', () => ({
  ProjectViewTabMenu: () => null,
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));
vi.mock('../api/projects-api.js', () => ({
  useProjectTaskPages: (...args: unknown[]) => {
    taskPagesSpy(...args);
    return {
      data: { pages: [{ items: [], nextCursor: null }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    };
  },
}));

import { ProjectViewTab } from './project-view-tab.js';

const PROJECT_ID = '10000000-0000-4000-8000-000000000001';
const TREE_VIEW: SavedView = {
  id: '20000000-0000-4000-8000-000000000001',
  name: 'Задачи с деревом',
  entity: 'task',
  level: 'project',
  scope: { kind: 'project', projectId: PROJECT_ID },
  filter: [],
  filterTree: {
    kind: 'group',
    logic: 'and',
    items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'active' }],
  },
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: '00000000-0000-4000-8000-000000000001',
};

afterEach(() => {
  cleanup();
  taskPagesSpy.mockClear();
});

/** Пресеты задач во вкладке сохранённого списка проекта с `filterTree` (#1919 п. 4). */
describe('ProjectViewTab: пресеты задач с filterTree (#1919)', () => {
  it('не кладёт scope/role/overdue в filterTree ни на одном из 9 пресетов и передаёт их через taskFilter', () => {
    render(<ProjectViewTab projectId={PROJECT_ID} view={TREE_VIEW} canManage={false} />);

    // Проходим все встроенные пресеты: ни один не должен класть служебные ключи в filterTree.
    for (const button of screen.getAllByRole('button')) {
      fireEvent.click(button);
      const lastCall = taskPagesSpy.mock.calls.at(-1);
      const ext = lastCall?.[2] as { filterTree?: unknown };
      expect(JSON.stringify(ext.filterTree ?? null)).not.toMatch(/"(scope|role|overdue)"/);
    }

    // Пресет «Просрочены» передаёт overdue: true в taskFilter.
    fireEvent.click(screen.getByRole('button', { name: 'Просрочены' }));
    expect(taskPagesSpy.mock.calls.at(-1)?.[3]).toMatchObject({ overdue: true });

    // Пресет «Я — ответственный» передаёт role: 'assignee' в taskFilter.
    fireEvent.click(screen.getByRole('button', { name: 'Я — ответственный' }));
    expect(taskPagesSpy.mock.calls.at(-1)?.[3]).toMatchObject({ role: 'assignee' });

    // Пресет «Требует действия» передаёт mode: 'my_actions' в taskFilter.
    fireEvent.click(screen.getByRole('button', { name: 'Требует действия' }));
    expect(taskPagesSpy.mock.calls.at(-1)?.[3]).toMatchObject({ mode: 'my_actions' });
  });
});
