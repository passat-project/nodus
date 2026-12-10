// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Permission,
  ui,
  type FolderTreeNode,
  type NodeKind,
  type ProcessType,
  type ProjectSchemeDocument,
  type ProjectType,
  type PublishWorkflowResult,
  type WorkflowDocument,
} from '@nodus/contracts';

import { useProjectTypeSchemeLayer } from './use-project-type-scheme-layer.js';

const TT_ID = '11111111-1111-4111-8111-111111111111';
const TR_ID = '22222222-2222-4222-8222-222222222222';
const ST_1 = '33333333-3333-4333-8333-333333333331';
const ST_2 = '33333333-3333-4333-8333-333333333332';

const openCardMock = vi.fn();
const mutateMock = vi.fn();
let mockPermissions: Permission[] = [Permission.WORKFLOW_MANAGE];

vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => openCardMock }));
vi.mock('../../../../shared/api/process-types-api.js', () => ({
  useAliveProcessTypes: () => ({
    data: [
      { id: TT_ID, name: 'Разработка', category: 'task', archivedAt: null, workflowId: 'wf-t1' },
    ] as ProcessType[],
  }),
}));
vi.mock('../../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (st: { user: { permissions: Permission[] } }) => unknown) =>
    selector({ user: { permissions: mockPermissions } }),
}));
vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [], isPending: false }),
}));
vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: [] }),
}));
vi.mock('../../../../shared/api/departments-list.js', () => ({ useDepartmentsList: () => [] }));
vi.mock('../../../../shared/workflow/workflow-api.js', () => ({
  useWorkflowDetail: () => ({ data: undefined }),
}));
vi.mock('../../api/project-catalog-mutations.js', () => ({
  useUpdateProjectType: () => ({ mutate: mutateMock, isPending: false }),
}));
vi.mock('../../api/project-type-roles.js', () => ({ useProjectTypeRoles: () => ({ data: [] }) }));
vi.mock('../../api/project-scheme.js', () => ({
  useSchemeTaskTypeFacts: () => ({ facts: new Map(), loading: false }),
}));

/** Фикстуры дерева папок и маршрута проекта. */
const TREE: FolderTreeNode[] = [
  {
    id: 'tn-1',
    parentId: null,
    kindId: 'nk-1',
    name: 'Папка А',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
];
const WORKFLOW = {
  stages: [
    { id: ST_1, name: 'Старт', color: 'neutral', systemState: 'waiting', isInitial: true },
    { id: ST_2, name: 'Работа', color: 'info', systemState: 'active', isInitial: false },
  ],
  transitions: [
    {
      id: TR_ID,
      name: 'В работу',
      fromStageId: ST_1,
      toStageId: ST_2,
      form: { enabled: false, sections: [] },
      rules: { conditions: [], validators: [], steps: [] },
    },
  ],
  actions: [],
} as unknown as WorkflowDocument;

/** Создаёт фикстуру типа проекта со схемой. */
const makeProjectType = (id: string, scheme?: Partial<ProjectSchemeDocument>): ProjectType =>
  ({
    id,
    name: `Тип ${id}`,
    folderTree: TREE,
    roles: [],
    scheme: {
      areas: [
        {
          id: 'area-1',
          treeNodeId: 'tn-1',
          condition: null,
          collapsed: false,
          position: { x: 0, y: 0 },
          width: 280,
          height: 200,
        },
      ],
      cards: [],
      edges: [],
      milestones: [],
      ...scheme,
    },
  }) as unknown as ProjectType;

/** Обёртка QueryClient для рендера хука. */
const makeWrapper = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
};

describe('useProjectTypeSchemeLayer', () => {
  beforeEach(() => {
    openCardMock.mockReset();
    mutateMock.mockReset();
    mockPermissions = [Permission.WORKFLOW_MANAGE];
  });
  afterEach(() => cleanup());

  it('добавляет карточку/связь, сбрасывает черновик и синхронизируется при смене типа или снимка', () => {
    const clearRouteSelection = vi.fn();
    const { result, rerender } = renderHook(
      ({ type, canSetup }: { type: ProjectType; canSetup: boolean }) =>
        useProjectTypeSchemeLayer({
          type,
          kinds: [{ id: 'nk-1', name: 'Кинда', actions: [] } as unknown as NodeKind],
          canSetup,
          workflow: WORKFLOW,
          clearRouteSelection,
        }),
      { wrapper: makeWrapper(), initialProps: { type: makeProjectType('pt-1'), canSetup: true } },
    );

    expect(result.current.dirty).toBe(false);
    expect(result.current.inspector).toBeNull();

    // Добавляем карточку, перерисовываем панель инструментов и добавляем связь.
    const tools = render(result.current.extraTools!);
    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.scheme.addCard }));
    expect(result.current.dirty).toBe(true);
    expect(result.current.inspector).not.toBeNull();
    expect(clearRouteSelection).toHaveBeenCalled();

    tools.rerender(result.current.extraTools!);
    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.scheme.addEdge }));
    expect(result.current.overlay.edges).toHaveLength(1);
    tools.unmount();

    // Откат и автоподтяжка свежего снимка при нетронутом черновике.
    act(() => result.current.onDiscardScheme());
    expect(result.current.dirty).toBe(false);
    rerender({
      type: makeProjectType('pt-1', { milestones: [{ transitionId: TR_ID, autoApply: true }] }),
      canSetup: true,
    });
    expect(result.current.dirty).toBe(false);

    // При изменённом черновике обновление того же типа сохраняет правки; смена type.id сбрасывает.
    const tools2 = render(result.current.extraTools!);
    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.scheme.addCard }));
    tools2.unmount();
    rerender({ type: makeProjectType('pt-1'), canSetup: true });
    expect(result.current.dirty).toBe(true);

    rerender({ type: makeProjectType('pt-2'), canSetup: true });
    expect(result.current.dirty).toBe(false);
    expect(result.current.inspector).toBeNull();

    mockPermissions = [];
    rerender({ type: makeProjectType('pt-2'), canSetup: false });
    expect(result.current.extraTools).toBeNull();
  });

  it('обрабатывает сворачивание области, перетаскивание, двойной клик, секцию вехи и сохранение', () => {
    const clearRouteSelection = vi.fn();
    const cardId = 'c-1';
    const type = makeProjectType('pt-1', {
      cards: [
        {
          id: cardId,
          areaId: 'area-1',
          typeId: TT_ID,
          name: 'Разработка',
          title: { kind: 'literal', value: 'Разработка' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'project_role', role: 'manager' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 20, y: 60 },
        },
      ],
      edges: [
        {
          id: 'e-ms',
          mode: 'auto',
          source: { kind: 'card', cardId, trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR_ID },
          enabled: true,
        },
      ],
    });

    const { result, rerender } = renderHook(
      ({ canSetup }: { canSetup: boolean }) =>
        useProjectTypeSchemeLayer({
          type,
          kinds: [{ id: 'nk-1', name: 'Кинда', actions: [] } as unknown as NodeKind],
          canSetup,
          workflow: WORKFLOW,
          clearRouteSelection,
        }),
      { wrapper: makeWrapper(), initialProps: { canSetup: true } },
    );

    // Первый двойной клик по карточке внутри области включает правку области, второй — открывает тип задачи.
    act(() => result.current.overlay.onNodeDoubleClick({ id: `card:${cardId}` } as never));
    act(() => result.current.overlay.onNodeDoubleClick({ id: `card:${cardId}` } as never));
    expect(openCardMock).toHaveBeenCalledWith({ kind: 'process-type', id: TT_ID });

    act(() => result.current.overlay.onNodeDrag(`card:${cardId}`, { x: 100, y: 120 }));
    expect(result.current.overlay.nodes.find((n) => n.id === `card:${cardId}`)?.position).toEqual({
      x: 100,
      y: 120,
    });
    act(() => result.current.overlay.onNodeDragStop(`card:${cardId}`, { x: 100, y: 120 }));
    // Чистое перемещение карточки внутри папки не делает схему dirty (автосохранение layout, #1376).
    expect(result.current.dirty).toBe(false);

    // Секция вехи перехода: включение автоперехода и выбор входящей связи.
    const milestoneUi = render(result.current.renderTransitionExtra(TR_ID));
    fireEvent.click(
      milestoneUi.getByRole('switch', { name: ui.projectScheme.scheme.milestoneAutoApply }),
    );
    expect(result.current.dirty).toBe(true);
    fireEvent.click(milestoneUi.getByRole('button', { name: /Разработка/ }));
    expect(result.current.inspector).not.toBeNull();
    milestoneUi.unmount();

    // Сохранение с ремаппингом временных id после публикации.
    mutateMock.mockImplementation((_payload, opts) => {
      opts.onSuccess({
        ...type,
        scheme: { ...type.scheme, areas: [], cards: [], edges: [], milestones: [] },
      });
      opts.onSettled();
    });
    act(() =>
      result.current.onSaveAfterPublish({
        workflowId: 'wf-1',
        version: 2,
        createdIds: { stages: {}, transitions: { 'new:tr': TR_ID }, actions: {} },
      } as unknown as PublishWorkflowResult),
    );
    expect(mutateMock).toHaveBeenCalledTimes(1);
    expect(result.current.dirty).toBe(false);

    // Сворачивание области и закрытие инспектора; в readOnly save не вызывается.
    act(() => {
      result.current.overlay.onNodeClick({ id: 'area:area-1' } as never);
    });
    const inspUi = render(result.current.inspector!);
    fireEvent.click(inspUi.getByRole('switch', { name: ui.projectScheme.scheme.collapseArea }));
    fireEvent.click(inspUi.getByRole('button', { name: ui.common.close }));
    expect(result.current.inspector).toBeNull();
    inspUi.unmount();

    rerender({ canSetup: false });
    act(() => {
      result.current.overlay.onNodeClick({ id: 'area:area-1' } as never);
    });
    const roInsp = render(result.current.inspector!);
    fireEvent.click(roInsp.getByRole('switch', { name: ui.projectScheme.scheme.collapseArea }));
    act(() => result.current.onSaveSchemeOnly());
    expect(mutateMock).toHaveBeenCalledTimes(1);
  });
});
