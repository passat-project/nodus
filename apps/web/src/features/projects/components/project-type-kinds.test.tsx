// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderTreeNode, NodeKind, ProjectType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import {
  useLiveProcessTypes,
  useUpdateTypeCreation,
} from '../../../shared/api/process-types-api.js';
import { useUpdateProjectType } from '../api/project-catalog-mutations.js';

vi.mock('../../../shared/api/process-types-api.js', () => ({
  useLiveProcessTypes: vi.fn(() => ({ data: [] })),
  useUpdateTypeCreation: vi.fn(),
}));
vi.mock('../../../shared/api/use-can-manage-workflows.js', () => ({
  useCanManageWorkflows: vi.fn(() => true),
}));
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: vi.fn(() => ({ data: [] })),
}));
vi.mock('../api/project-catalog-mutations.js', () => ({
  useUpdateProjectType: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
}));

import { ProjectTypeKindsTab } from './project-type-kinds.js';

const KIND_A = '70000000-0000-4000-8000-000000000001';
const KIND_B = '70000000-0000-4000-8000-000000000002';
const KIND_ARCHIVED = '70000000-0000-4000-8000-000000000003';
const P1 = '11111111-1111-4111-8111-111111111111';

const kind = (id: string, name: string, patch: Partial<NodeKind> = {}) =>
  ({
    id,
    name,
    icon: 'folder',
    color: 'blue',
    archivedAt: null,
    form: { fields: [] },
    ...patch,
  }) as unknown as NodeKind;

const kinds = [kind(KIND_A, 'Комплект'), kind(KIND_B, 'Здание')] as NodeKind[];
const archivedKind = kind(KIND_ARCHIVED, 'Старый', {
  archivedAt: '2026-11-01T00:00:00.000Z',
});

const treeNode = (id: string, kindId: string, name: string): FolderTreeNode => ({
  id,
  parentId: null,
  kindId,
  name,
  mode: 'always',
  presetFields: {},
  sortOrder: 0,
});

const projectType = (patch: Partial<ProjectType> = {}) =>
  ({
    id: P1,
    name: 'Договор',
    icon: 'file-text',
    color: 'blue',
    form: { fields: [] },
    kindIds: null,
    folderTree: [],
    archivedAt: null,
    ...patch,
  }) as unknown as ProjectType;

function setup(
  options: {
    typePatch?: Partial<ProjectType>;
    canSetup?: boolean;
    tasks?: unknown[];
    pageKinds?: NodeKind[];
  } = {},
) {
  const { typePatch = {}, canSetup = true, tasks = [], pageKinds = kinds } = options;
  const update = { mutate: vi.fn(), isPending: false };
  const updateScope = { mutate: vi.fn() };
  vi.mocked(useUpdateProjectType).mockReturnValue(update as never);
  vi.mocked(useUpdateTypeCreation).mockReturnValue(updateScope as never);
  vi.mocked(useLiveProcessTypes).mockReturnValue({ data: tasks } as never);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ProjectTypeKindsTab type={projectType(typePatch)} kinds={pageKinds} canSetup={canSetup} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { update, updateScope };
}

describe('вкладка «Типы папок» — единый конструктор дерева папок (#468, #556, #857)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('показывает единый конструктор дерева без подвкладок и старой кнопки «Подключить папку»', () => {
    setup();
    expect(screen.getByText(ui.projectScheme.tree.paletteTitle)).toBeTruthy();
    expect(screen.getByText('Комплект')).toBeTruthy();
    expect(screen.getByText('Здание')).toBeTruthy();
    expect(screen.getByText(ui.projectScheme.tree.emptyTitle)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: ui.automation.entry.connectFolderKind }),
    ).toBeNull();
  });

  it('добавление папки из палитры в дерево и сохранение синхронно записывают folderTree и kindIds', () => {
    const { update } = setup();
    const paletteRow = screen.getByText('Комплект').parentElement!;
    fireEvent.click(
      within(paletteRow).getByRole('button', { name: ui.projectScheme.tree.addToRoot }),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.tree.saveTree }));
    expect(update.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: P1,
        kindIds: [KIND_A],
        folderTree: [expect.objectContaining({ kindId: KIND_A, name: 'Комплект' })],
      }),
    );
  });

  it('архивные виды папок не попадают в левую палитру перетаскивания', () => {
    setup({ pageKinds: [...kinds, archivedKind] });
    expect(screen.getByText('Комплект')).toBeTruthy();
    expect(screen.queryByText('Старый')).toBeNull();
  });

  it('без права настройки левая палитра скрыта, а собранное дерево читается в readOnly', () => {
    setup({
      canSetup: false,
      typePatch: { folderTree: [treeNode('n1', KIND_A, 'Комплекты АР')] },
    });
    expect(screen.queryByText(ui.projectScheme.tree.paletteTitle)).toBeNull();
    expect(screen.getByText('Комплекты АР')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.projectScheme.tree.saveTree })).toBeNull();
  });

  it('у папок, включённых в дерево, есть выключенные привязанные работы — предложение разрешить', () => {
    const boundTask = {
      id: 't1',
      name: 'Задание смежнику',
      category: 'task',
      config: {
        creation: {
          excludedProjectTypeIds: [P1],
          folderKindId: KIND_A,
          withoutProject: true,
        },
      },
    };
    const { updateScope } = setup({
      typePatch: { folderTree: [treeNode('n1', KIND_A, 'Комплекты АР')] },
      tasks: [boundTask],
    });
    const action = screen.getByRole('button', { name: ui.projects.schemasSuggestWorks });
    expect(screen.getByText(ui.projects.schemasSuggestWorksNote)).toBeTruthy();
    fireEvent.click(action);
    expect(updateScope.mutate).toHaveBeenCalledWith({
      typeId: 't1',
      creation: expect.objectContaining({ excludedProjectTypeIds: [] }),
    });
  });
});
