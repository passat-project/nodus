// @vitest-environment jsdom
/* eslint-disable nodus-internal/max-lines-warn -- единый сценарный набор мобильной
   ветки вкладки «Структура» (пусто, задачи без папок, действия и поиск) на общей фикстуре */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NodeKind,
  ProjectNode,
  ProjectStructureResponse,
  ProjectType,
  TaskListItem,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { PROJECT_ID, TYPE_ID, B1_ID, AR_ID, TASK_IN_ID, ME_ID, openCard, moveTaskMutate, world } =
  vi.hoisted(() => ({
    PROJECT_ID: '12000000-0000-4000-8000-000000000001',
    TYPE_ID: '41000000-0000-4000-8000-0000000000e1',
    B1_ID: '43000000-0000-4000-8000-000000000001',
    AR_ID: '43000000-0000-4000-8000-000000000002',
    TASK_IN_ID: '21000000-0000-4000-8000-000000000001',
    ME_ID: '11000000-0000-4000-8000-000000000001',
    openCard: vi.fn(),
    moveTaskMutate: vi.fn(),
    world: { structure: null as ProjectStructureResponse | null, tasks: [] as TaskListItem[] },
  }));

const ZERO_ROLLUP = {
  taskCount: 0,
  doneCount: 0,
  plannedMinutes: 0,
  spentMinutes: 0,
  nearestDeadline: null,
  latestDeadline: null,
} as const;
const BUILDING: NodeKind = {
  id: '44000000-0000-4000-8000-000000000004',
  name: 'Здание',
  icon: 'building',
  color: 'sky',
  archivedAt: null,
  form: { fields: [] },
};
const SECTION: NodeKind = {
  id: '44000000-0000-4000-8000-000000000005',
  name: 'Раздел',
  icon: 'listTree',
  color: 'pink',
  archivedAt: null,
  form: { fields: [] },
};
const KINDS = [BUILDING, SECTION];
const USER = { id: ME_ID, displayName: 'Клевантович А.', avatarUrl: null };
const TASK_TYPE = {
  id: '31000000-0000-4000-8000-000000000001',
  code: 'std',
  name: 'Стандартный',
  category: 'task',
  icon: 'square-check',
  color: 'teal',
} as const;
const TASK_STAGE = {
  id: '32000000-0000-4000-8000-000000000001',
  name: 'В работе',
  order: 0,
  systemState: 'active',
  color: 'info',
  outcome: null,
} as const;

function makeNode(id: string, parentId: string | null, name: string): ProjectNode {
  return {
    id,
    parentId,
    kindId: parentId ? SECTION.id : BUILDING.id,
    name,
    code: null,
    customFields: {},
    rollup: ZERO_ROLLUP,
    createdAt: '2026-10-01T00:00:00.000Z',
  };
}

function makeTask(
  id: string,
  number: number,
  title: string,
  nodeId: string | null,
  parentId: string | null = null,
): TaskListItem {
  return {
    id,
    number,
    title,
    type: TASK_TYPE,
    stage: TASK_STAGE,
    personalStageId: null,
    priority: 'normal',
    deadline: null,
    creator: USER,
    assignee: USER,
    participants: [],
    project: { id: PROJECT_ID, code: '22-01', name: 'Главный корпус', color: 'blue' },
    parentId,
    nodeId,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    customFields: {},
    updatedAt: '2026-11-01T09:00:00.000Z',
  };
}

const TREE_TASKS: TaskListItem[] = [
  makeTask(TASK_IN_ID, 201, 'Согласовать АР', AR_ID),
  makeTask('21000000-0000-4000-8000-000000000002', 202, 'Задача вне структуры', null),
];

const TYPES: ProjectType[] = [
  {
    id: TYPE_ID,
    name: 'Договор',
    workflowId: '51000000-0000-4000-8000-000000000001',
    icon: 'file-text',
    color: 'blue',
    kindIds: null,
    archivedAt: null,
    form: { fields: [] },
  },
];

vi.mock('../../../../shared/lib/use-mobile.js', () => ({ useIsMobile: () => true }));
vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => openCard }));
vi.mock('../../../../shared/ui/adaptive-sheet.js', () => ({
  AdaptiveSheet: ({
    open,
    title,
    children,
  }: {
    open: boolean;
    title: React.ReactNode;
    children: React.ReactNode;
  }) =>
    open ? (
      <div role="dialog" aria-label={String(title)}>
        {children}
      </div>
    ) : null,
}));
vi.mock('../../../../shared/auth-store.js', () => {
  const state = {
    user: { id: ME_ID, permissions: ['project.setup.manage'], modules: ['projects'] },
  };
  const useAuthStore = (selector: (s: typeof state) => unknown) => selector(state);
  return { useAuthStore: Object.assign(useAuthStore, { getState: () => state }) };
});
vi.mock('../../../../shared/api/projects-list.js', () => ({
  projectsKeys: {
    all: ['projects'],
    types: () => ['projects'],
    detail: (id: string) => [id],
    nodeActions: (p: string, n: string) => ['projects', p, 'nodes', n, 'actions'],
    nodeActionsAll: (p: string) => ['projects', p, 'nodes'],
  },
  useProjectTypes: () => ({ data: TYPES, isLoading: false }),
  useProjectsList: () => ({ data: { items: [], nextCursor: null } }),
  useProjectGroups: () => ({ data: [] }),
}));
vi.mock('../../../../shared/api/users-list.js', () => ({
  useUsersList: () => ({ data: { items: [] } }),
  useActiveUsersList: () => ({ data: { items: [] } }),
  useUsersSearch: () => ({ data: { items: [] }, isFetching: false }),
}));
vi.mock('../../../../shared/api/departments-list.js', () => ({ useDepartmentsList: () => [] }));
vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  dictionariesKeys: { items: (code: string) => ['dictionaries', code] },
  fetchDictionaryItems: async () => [],
  useDictionaries: () => ({ data: [] }),
  useDictionaryItems: () => ({ data: [] }),
}));
vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
  useNumberHostAssignments: () => ({ data: { items: [] } }),
}));
vi.mock('../../../../shared/custom-fields/formula/formula-move-preview.js', () => ({
  previewTaskMoveBatch: vi.fn(),
  useFormulaMoveGate: () => ({
    offer: (_p: Promise<unknown>, run: () => void) => {
      run();
    },
    dialogProps: {
      open: false,
      changes: [],
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    },
  }),
  useNodeMovePreview: () => ({ mutateAsync: vi.fn(async () => null) }),
  useTaskMovePreview: () => ({ mutateAsync: vi.fn(async () => null) }),
}));
vi.mock('../../../../shared/tasks/task-create-store.js', () => ({ openTaskCreate: vi.fn() }));
vi.mock('../api/structure-api.js', () => ({
  structureKeys: { of: (projectId: string) => ['projects', 'structure', projectId] },
  useProjectStructure: () => ({ data: world.structure, isLoading: false }),
  useMoveNode: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateNode: () => ({ mutate: vi.fn(), isPending: false }),
  useBatchCreateNodes: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateNode: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteNode: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../api/structure-task-mutations.js', () => ({
  useMoveTaskNode: () => ({ mutate: moveTaskMutate, isPending: false }),
  useSetTasksNode: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../api/projects-api.js', () => ({
  useProjectDetail: () => ({
    data: { id: PROJECT_ID, name: 'Главный корпус', type: { id: TYPE_ID, name: 'Договор' } },
  }),
  useProjectTaskPages: () => ({ data: { pages: [{ items: world.tasks, nextCursor: null }] } }),
}));
vi.mock('../../node-kinds/api/node-kinds-api.js', () => ({ useRefreshNodeKinds: () => vi.fn() }));

import { StructureTab } from './structure-tab.js';

function renderMobileTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StructureTab projectId={PROJECT_ID} canManage readOnly={false} />
    </QueryClientProvider>,
  );
}

describe('StructureTab — мобильная ветка (< 768px)', () => {
  beforeEach(() => {
    localStorage.clear();
    world.structure = {
      nodes: [makeNode(B1_ID, null, 'Здание 1'), makeNode(AR_ID, B1_ID, 'Раздел АР')],
      kinds: KINDS,
      customFieldRefs: [],
    };
    world.tasks = TREE_TASKS;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('рендерит пустое состояние при 0 папок и 0 задач и открывает создание папки по FAB', async () => {
    world.structure = { nodes: [], kinds: KINDS, customFieldRefs: [] };
    world.tasks = [];
    renderMobileTab();

    expect(screen.getByText(ui.structure.empty)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.structure.createNode }));
    await waitFor(() =>
      expect(
        screen.getByText(ui.structure.createNode, { selector: '[data-slot="dialog-title"]' }),
      ).toBeTruthy(),
    );
  });

  it('0 папок и задачи с подзадачами на мобильном: показывает секцию «Без папки», поиск и FAB (#1738)', async () => {
    const parentId = '21000000-0000-4000-8000-000000000010';
    const childId = '21000000-0000-4000-8000-000000000011';
    world.structure = { nodes: [], kinds: KINDS, customFieldRefs: [] };
    world.tasks = [
      makeTask(parentId, 301, 'Родительская задача', null),
      makeTask(childId, 302, 'Вложенная подзадача', null, parentId),
    ];
    renderMobileTab();

    expect(screen.queryByText(ui.structure.empty)).toBeNull();
    expect(screen.getByText(ui.structure.noNodeSection)).toBeTruthy();
    expect(screen.getByText('Родительская задача')).toBeTruthy();
    expect(screen.getByText('Вложенная подзадача')).toBeTruthy();
    expect(screen.getByRole('button', { name: ui.structure.createNode })).toBeTruthy();

    fireEvent.click(screen.getByText('Вложенная подзадача'));
    expect(openCard).toHaveBeenCalledWith({ kind: 'task', id: childId });

    // Поиск и сброс работают, когда в проекте нет ни одной папки.
    const searchInput = await screen.findByLabelText(ui.common.search);
    fireEvent.change(searchInput, { target: { value: 'нет-такой-задачи' } });
    expect(screen.getByText(ui.structure.searchEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.structure.searchReset }));
    expect(screen.getByText('Родительская задача')).toBeTruthy();
  });

  it('показывает чистый список без таблицы/чекбоксов, открывает свойства, задачу, шторку и сбрасывает поиск', async () => {
    renderMobileTab();

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('list', { name: ui.projects.tabStructure })).toBeTruthy();

    // Клик по задаче открывает её карточку.
    fireEvent.click(screen.getByText('Согласовать АР'));
    expect(openCard).toHaveBeenCalledWith({ kind: 'task', id: TASK_IN_ID });

    // Сворачивание секции «Без папки» прячет её задачи.
    fireEvent.click(screen.getByText(ui.structure.noNodeSection));
    expect(screen.queryByText('Задача вне структуры')).toBeNull();

    // Действия задачи через мобильную шторку: перенос и «Убрать из структуры».
    const taskRow = document.querySelector(`[data-mobile-structure-task="${TASK_IN_ID}"]`)!;
    fireEvent.click(
      within(taskRow as HTMLElement).getByRole('button', { name: ui.common.rowMenu }),
    );
    fireEvent.click(screen.getByText(ui.structure.moveTasksTo));
    await waitFor(() =>
      expect(
        screen.getByText(ui.structure.moveTasksTo, { selector: '[data-slot="dialog-title"]' }),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    fireEvent.click(
      within(taskRow as HTMLElement).getByRole('button', { name: ui.common.rowMenu }),
    );
    fireEvent.click(screen.getByText(ui.structure.removeFromStructure));
    expect(moveTaskMutate).toHaveBeenCalledWith({ taskId: TASK_IN_ID, nodeId: null });

    // Тап по папке открывает панель свойств и скрывает FAB.
    fireEvent.click(screen.getByText('Здание 1'));
    await waitFor(() =>
      expect((screen.getByLabelText(ui.structure.nodeName) as HTMLInputElement).value).toBe(
        'Здание 1',
      ),
    );
    expect(screen.queryByRole('button', { name: ui.structure.createNode })).toBeNull();

    // Поиск без совпадений показывает пустое состояние и кнопку сброса.
    const searchInput = screen.getByLabelText(ui.common.search);
    fireEvent.change(searchInput, { target: { value: 'несуществующая-папка' } });
    expect(screen.getByText(ui.structure.searchEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.structure.searchReset }));
    expect(document.querySelector(`[data-mobile-structure-node="${B1_ID}"]`)).toBeTruthy();
  });
});
