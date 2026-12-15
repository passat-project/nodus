// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectStructureResponse, ProjectType, TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { setCurrentUserId } from '../../../../shared/lib/current-user-id.js';
import {
  buildWorkspaceScopeKey,
  filterWorkspaceStorageKey,
} from '../../../../shared/views/list-filters-storage.js';
import {
  makeNodeFieldDefinition,
  makeStructureTask,
  makeTestProjectTypes,
  makeTreeStructure,
} from './structure-tab-filter.fixtures.js';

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
  // Переключаемое состояние мира: загрузка / пусто / дерево.
  world: { loading: true, structure: null as ProjectStructureResponse | null },
}));

/** StructureTab (#467, #631), фильтр по атрибутам: вынесено из
 *  structure-tab.test.tsx (лимит строк файла); моки и хелперы продублированы. */

const treeStructure = () => makeTreeStructure(B1_ID, AR_ID, NOTE_ID);

const TREE_TASKS: TaskListItem[] = [
  makeStructureTask(TASK_IN_ID, 201, 'Согласовать АР', AR_ID, PROJECT_ID, ME_ID),
  makeStructureTask(
    '21000000-0000-4000-8000-000000000002',
    202,
    'Задача вне структуры',
    null,
    PROJECT_ID,
    ME_ID,
  ),
];

const TYPES: ProjectType[] = makeTestProjectTypes(TYPE_ID);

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
    data: [makeNodeFieldDefinition(NOTE_ID, 'Примечание')],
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
  useProjectTaskPages: () => ({ data: { pages: [{ items: TREE_TASKS, nextCursor: null }] } }),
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
    // auth-store в этом файле замокан — мост «текущий пользователь» заполняем
    // так же, как это делает настоящий стор (ключи личных настроек — AUD-005).
    setCurrentUserId(ME_ID);
    world.loading = true;
    world.structure = null;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    setCurrentUserId(null);
  });

  it('фильтр по атрибуту: совпадение с путём до корня, задачи и «Без папки» скрыты', () => {
    world.loading = false;
    world.structure = treeStructure();
    // Фильтры тулбара живут в кэше workspace v2 под составным ключом «projects.structure» + projectId (#1319).
    const viewId = '91000000-0000-4000-8000-000000000001';
    localStorage.setItem(
      filterWorkspaceStorageKey(ME_ID, buildWorkspaceScopeKey('projects.structure', PROJECT_ID)),
      JSON.stringify({
        views: [
          {
            id: viewId,
            name: 'Фасад',
            entity: 'folder',
            scope: { kind: 'project', projectId: PROJECT_ID },
            level: 'personal',
            filter: [],
            filterTree: {
              kind: 'group',
              logic: 'and',
              items: [{ kind: 'rule', field: `cf.${NOTE_ID}`, op: 'contains', value: 'фасад' }],
            },
            includeColumns: false,
            sort: [],
            totals: [],
            columns: [],
            createdAt: '2026-12-01T00:00:00.000Z',
            createdBy: ME_ID,
          },
        ],
        effectivePin: { kind: 'view', viewId },
        effectiveVisibleFields: null,
        companyDefaultsMeta: { defaultsEpoch: 1, fieldsEpoch: 1 },
        canManageCompanyDefaults: false,
      }),
    );
    renderTab();

    expect(screen.getByText('Здание 1')).toBeTruthy();
    // Неподходящий потомок, задачи и «Без папки» фильтром скрыты.
    expect(screen.queryByText('Раздел АР')).toBeNull();
    expect(screen.queryByText('Согласовать АР')).toBeNull();
    expect(screen.queryByText(ui.structure.noNodeSection)).toBeNull();
    expect(screen.queryByText('Задача вне структуры')).toBeNull();
  });

  it('сворачивание ветки прячет потомков со счётчиком', () => {
    world.loading = false;
    world.structure = treeStructure();
    renderTab();

    fireEvent.click(screen.getAllByRole('button', { name: ui.tasks.collapseBranch })[0]!);
    expect(screen.queryByText('Раздел АР')).toBeNull();
    expect(screen.queryByText('Согласовать АР')).toBeNull();
    // Счётчик свернутых: раздел АР и его задача.
    expect(screen.getByText('+2')).toBeTruthy();
  });
});
