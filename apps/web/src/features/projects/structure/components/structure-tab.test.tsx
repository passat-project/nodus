// @vitest-environment jsdom
/* eslint-disable nodus-internal/max-lines-warn -- один сценарный набор вкладки
   «Структура»: дерево, панель свойств, меню, перенос задач на общей фикстуре */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CustomFieldDefinition,
  NodeKind,
  ProjectNode,
  ProjectStructureResponse,
  ProjectType,
  TaskListItem,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const {
  PROJECT_ID,
  TYPE_ID,
  B1_ID,
  AR_ID,
  TASK_IN_ID,
  NOTE_ID,
  ME_ID,
  openCard,
  openTaskCreate,
  moveNodeMutate,
  createNodeMutate,
  updateNodeMutate,
  world,
} = vi.hoisted(() => ({
  PROJECT_ID: '12000000-0000-4000-8000-000000000001',
  TYPE_ID: '41000000-0000-4000-8000-0000000000e1',
  B1_ID: '43000000-0000-4000-8000-000000000001',
  AR_ID: '43000000-0000-4000-8000-000000000002',
  TASK_IN_ID: '21000000-0000-4000-8000-000000000001',
  NOTE_ID: 'c0000000-0000-4000-8000-0000000000f3',
  ME_ID: '11000000-0000-4000-8000-000000000001',
  openCard: vi.fn(),
  openTaskCreate: vi.fn(),
  moveNodeMutate: vi.fn(),
  createNodeMutate: vi.fn(),
  updateNodeMutate: vi.fn(),
  // Переключаемое состояние мира: загрузка / пусто / дерево / задачи без папок.
  world: {
    loading: true,
    structure: null as ProjectStructureResponse | null,
    tasks: [] as TaskListItem[],
  },
}));

const ZERO_ROLLUP = {
  taskCount: 0,
  doneCount: 0,
  plannedMinutes: 0,
  spentMinutes: 0,
  nearestDeadline: null,
  latestDeadline: null,
} as const;

function kind(
  id: string,
  name: string,
  icon: NodeKind['icon'],
  color: NodeKind['color'],
): NodeKind {
  return { id, name, icon, color, archivedAt: null, form: { fields: [] } };
}

const BUILDING = kind(
  '44000000-0000-4000-8000-000000000004',
  'Здание по генплану',
  'building',
  'sky',
);
const SECTION = kind('44000000-0000-4000-8000-000000000005', 'Раздел', 'listTree', 'pink');
const KINDS = [BUILDING, SECTION];

function nodeOf(
  id: string,
  parentId: string | null,
  name: string,
  customFields: ProjectNode['customFields'],
): ProjectNode {
  return {
    id,
    parentId,
    kindId: parentId ? SECTION.id : BUILDING.id,
    name,
    code: null,
    customFields,
    rollup: ZERO_ROLLUP,
    createdAt: '2026-10-01T00:00:00.000Z',
  };
}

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

function taskOf(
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

/** Дерево: Здание 1 (примечание «фасад») → раздел АР, задача в разделе +
 *  задача вне структуры («Без папки»). */
function treeStructure(): ProjectStructureResponse {
  return {
    nodes: [
      nodeOf(B1_ID, null, 'Здание 1', { [NOTE_ID]: 'Фасад — навесной' }),
      nodeOf(AR_ID, B1_ID, 'Раздел АР', {}),
    ],
    kinds: KINDS,
    customFieldRefs: [],
  };
}

const TREE_TASKS: TaskListItem[] = [
  taskOf(TASK_IN_ID, 201, 'Согласовать АР', AR_ID),
  taskOf('21000000-0000-4000-8000-000000000002', 202, 'Задача вне структуры', null),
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

function nodeDefinition(id: string, name: string): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type: 'text',
    name,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: KINDS.map((k) => k.id),
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => openCard }));

vi.mock('../../../../shared/auth-store.js', () => {
  const state = {
    user: { id: ME_ID, permissions: ['project.setup.manage'], modules: ['projects'] },
  };
  // projectsAvailable() зовёт СТАТИКУ useAuthStore.getState() (без моков
  // VITE_API_MOCK доходит до живого модуля) — статика обязана быть на хуке.
  const useAuthStore = (selector: (s: typeof state) => unknown) => selector(state);
  return { useAuthStore: Object.assign(useAuthStore, { getState: () => state }) };
});

vi.mock('../../../../shared/api/projects-list.js', () => ({
  // Ключи кэша нужны соседним модулям (node-kinds, формулы #632) — мок
  // обязан отдавать их наравне с хуками.
  projectsKeys: {
    all: ['projects'],
    types: () => ['projects'],
    detail: (id: string) => [id],
    nodeActions: (projectId: string, nodeId: string) => [
      'projects',
      projectId,
      'nodes',
      nodeId,
      'actions',
    ],
    nodeActionsAll: (projectId: string) => ['projects', projectId, 'nodes'],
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
  useCustomFieldDefinitions: () => ({
    // Атрибут «Примечание» привязан к обоим видам папок дерева.
    data: [nodeDefinition(NOTE_ID, 'Примечание')],
  }),
}));

vi.mock('../../../../shared/tasks/task-create-store.js', () => ({ openTaskCreate }));

vi.mock('../api/structure-api.js', () => ({
  structureKeys: { of: (projectId: string) => ['projects', 'structure', projectId] },
  useProjectStructure: () => ({ data: world.structure, isLoading: world.loading }),
  useMoveNode: () => ({ mutate: moveNodeMutate, isPending: false }),
  useCreateNode: () => ({ mutate: createNodeMutate, isPending: false }),
  useBatchCreateNodes: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateNode: () => ({ mutate: updateNodeMutate, isPending: false }),
  useDeleteNode: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('../api/structure-task-mutations.js', () => ({
  useMoveTaskNode: () => ({ mutate: vi.fn(), isPending: false }),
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

// Подвод к краю скроллит контейнер ResizeObserver-ом — jsdom его не даёт.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function renderTab(props: { canManage?: boolean; readOnly?: boolean } = {}) {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StructureTab
        projectId={PROJECT_ID}
        canManage={props.canManage ?? true}
        readOnly={props.readOnly ?? false}
      />
    </QueryClientProvider>,
  );
}

describe('StructureTab: дерево папок с задачами и фильтр по атрибутам (#467, #631)', () => {
  beforeEach(() => {
    localStorage.clear();
    world.loading = true;
    world.structure = null;
    world.tasks = TREE_TASKS;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('загрузка — скелетоны вместо таблицы', () => {
    renderTab();
    expect(screen.queryByRole('table', { name: ui.projects.tabStructure })).toBeNull();
    expect(screen.queryByText('Здание 1')).toBeNull();
  });

  it('пустая структура: при 0 папок и 0 задач кнопка пустоты открывает окно создания папки', async () => {
    world.loading = false;
    world.structure = { nodes: [], kinds: KINDS, customFieldRefs: [] };
    world.tasks = [];
    renderTab();

    expect(screen.getByText(ui.structure.empty)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: ui.structure.createNode })[0]!);
    // Заголовок окна создания папки появился (кнопка пустоты = тот же хост).
    await waitFor(() =>
      expect(
        screen.getByText(ui.structure.createNode, { selector: '[data-slot="dialog-title"]' }),
      ).toBeTruthy(),
    );
  });

  it('0 папок и задачи с подзадачами: вместо заглушки показывается секция «Без папки» с деревом (#1738)', () => {
    const parentId = '21000000-0000-4000-8000-000000000010';
    const childId = '21000000-0000-4000-8000-000000000011';
    world.loading = false;
    world.structure = { nodes: [], kinds: KINDS, customFieldRefs: [] };
    world.tasks = [
      taskOf(parentId, 301, 'Родительская задача', null),
      taskOf(childId, 302, 'Вложенная подзадача', null, parentId),
    ];
    renderTab();

    expect(screen.queryByText(ui.structure.empty)).toBeNull();
    expect(screen.getByRole('table', { name: ui.projects.tabStructure })).toBeTruthy();
    expect(screen.getByText(ui.structure.noNodeSection)).toBeTruthy();
    expect(screen.getByText('Родительская задача')).toBeTruthy();
    expect(screen.getByText('Вложенная подзадача')).toBeTruthy();
    expect(screen.getByRole('button', { name: ui.structure.createNode })).toBeTruthy();

    // Сворачивание ветки задачи скрывает подзадачу и оставляет счётчик +1.
    const parentRow = screen.getByText('Родительская задача').closest('[role="row"]')!;
    fireEvent.click(
      parentRow.querySelector(`button[aria-label="${ui.tasks.collapseBranch}"]`) as HTMLElement,
    );
    expect(screen.queryByText('Вложенная подзадача')).toBeNull();
    expect(screen.getByText('+1')).toBeTruthy();

    // Разворачивание возвращает подзадачу, а клик открывает её карточку.
    fireEvent.click(
      parentRow.querySelector(`button[aria-label="${ui.tasks.expandBranch}"]`) as HTMLElement,
    );
    fireEvent.click(screen.getByText('Вложенная подзадача'));
    expect(openCard).toHaveBeenCalledWith({ kind: 'task', id: childId }, expect.any(Object));

    // Поиск без совпадений показывает пустой результат и кнопку сброса.
    const searchInput = screen.getByLabelText(ui.common.search);
    fireEvent.change(searchInput, { target: { value: 'несуществующая-задача' } });
    expect(screen.getByText(ui.structure.searchEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.structure.searchReset }));
    expect(screen.getByText('Родительская задача')).toBeTruthy();
  });

  it('0 папок и задачи в режиме readOnly: дерево доступно, кнопка создания папки скрыта (#1738)', () => {
    world.loading = false;
    world.structure = { nodes: [], kinds: KINDS, customFieldRefs: [] };
    world.tasks = [taskOf('21000000-0000-4000-8000-000000000010', 301, 'Только чтение', null)];
    renderTab({ readOnly: true });

    expect(screen.queryByText(ui.structure.empty)).toBeNull();
    expect(screen.queryByRole('button', { name: ui.structure.createNode })).toBeNull();
    expect(screen.getByText(ui.structure.noNodeSection)).toBeTruthy();
    expect(screen.getByText('Только чтение')).toBeTruthy();
  });

  it('дерево: папки с задачами, секция «Без папки», клики по строкам', async () => {
    world.loading = false;
    world.structure = treeStructure();
    renderTab();

    // Папки и задачи-листья (в структуре и «Без папки»).
    expect(screen.getByText('Здание 1')).toBeTruthy();
    expect(screen.getByText('Раздел АР')).toBeTruthy();
    expect(screen.getByText('Согласовать АР')).toBeTruthy();
    expect(screen.getByText(ui.structure.noNodeSection)).toBeTruthy();
    expect(screen.getByText('Задача вне структуры')).toBeTruthy();
    // Атрибутные колонки (#632) скрыты по умолчанию — значения в таблице нет.
    expect(screen.queryByText('Фасад — навесной')).toBeNull();

    // Клик по папке с детьми — визуально выбирает строку и сворачивает/разворачивает ветку,
    // панель свойств не открывается (#731, #2068): свойства — командой ПКМ-меню.
    fireEvent.click(screen.getByText('Здание 1'));
    const nodeRow = screen.getByText('Здание 1').closest('[role="row"]')!;
    expect(nodeRow.getAttribute('data-active')).toBe('true');
    expect(screen.queryByLabelText(ui.structure.nodeName)).toBeNull();
    expect(screen.queryByText('Раздел АР')).toBeNull();
    // Повторный клик по ветке раскрывает её обратно.
    fireEvent.click(screen.getByText('Здание 1'));
    expect(screen.getByText('Раздел АР')).toBeTruthy();

    fireEvent.contextMenu(nodeRow);
    fireEvent.click(await screen.findByText(ui.structure.properties));
    await waitFor(() =>
      expect((screen.getByLabelText(ui.structure.nodeName) as HTMLInputElement).value).toBe(
        'Здание 1',
      ),
    );

    // Выбор другой папки не подменяет открытую панель (#731, #2068);
    // повторный клик возвращает дочернюю задачу в видимую область.
    fireEvent.click(screen.getByText('Раздел АР'));
    expect((screen.getByLabelText(ui.structure.nodeName) as HTMLInputElement).value).toBe(
      'Здание 1',
    );
    const otherRow = screen.getByText('Раздел АР').closest('[role="row"]')!;
    expect(otherRow.getAttribute('data-active')).toBe('true');
    expect(screen.queryByText('Согласовать АР')).toBeNull();
    fireEvent.click(screen.getByText('Раздел АР'));
    expect(screen.getByText('Согласовать АР')).toBeTruthy();

    // Клавиатура: пробел на строке — тот же выбор строки, панель не трогает.
    fireEvent.keyDown(nodeRow, { key: ' ' });
    expect(nodeRow.getAttribute('aria-selected')).toBe('true');
    expect((screen.getByLabelText(ui.structure.nodeName) as HTMLInputElement).value).toBe(
      'Здание 1',
    );

    // Клик по строке задачи открывает её карточку (якорь — прямоугольник
    // строки; jsdom отдаёт plain object вместо DOMRect).
    fireEvent.click(screen.getByText('Согласовать АР'));
    expect(openCard).toHaveBeenCalledWith({ kind: 'task', id: TASK_IN_ID }, expect.any(Object));
  });

  it('readOnly: без кнопки создания, дерево читается', () => {
    world.loading = false;
    world.structure = treeStructure();
    renderTab({ readOnly: true });

    expect(screen.queryByRole('button', { name: ui.structure.createNode })).toBeNull();
    expect(screen.getByText('Здание 1')).toBeTruthy();
    expect(screen.getByText(ui.structure.noNodeSection)).toBeTruthy();
  });
});
