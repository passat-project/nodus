// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Connection, Edge, Node, OnNodeDrag } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  FolderTreeNode,
  NodeKind,
  ProcessType,
  ProjectSchemeDocument,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ProjectSchemeEditor } from './project-scheme-editor.js';

const openCardMock = vi.fn();
const toastInfoMock = vi.fn();

/** Последние пропсы, переданные в FlowCanvas, для вызова коллбэков холста. */
let lastCanvasProps: {
  nodes: Node[];
  edges: Edge[];
  onConnect?: (conn: Connection) => void;
  onNodeDrag?: OnNodeDrag<Node>;
  onNodeDragStop?: OnNodeDrag<Node>;
  onNodeClick?: (e: React.MouseEvent, node: Node) => void;
  onNodeDoubleClick?: (e: React.MouseEvent, node: Node) => void;
  onEdgeClick?: (e: React.MouseEvent, edge: Edge) => void;
  onPaneClick?: () => void;
} | null = null;

vi.mock('sonner', () => ({ toast: { info: (...args: unknown[]) => toastInfoMock(...args) } }));
vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => openCardMock }));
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
vi.mock('../../api/project-scheme.js', () => ({
  useSchemeTaskTypeFacts: () => ({ facts: new Map(), loading: false }),
}));
vi.mock('../../../../shared/flow/flow-canvas.js', () => ({
  FlowCanvas: (props: typeof lastCanvasProps) => {
    lastCanvasProps = props;
    return <div data-testid="mock-flow-canvas" />;
  },
}));

/** Фикстуры дерева папок, маршрута проекта и типа задачи. */
const TREE: FolderTreeNode[] = [
  {
    id: 'tn-1',
    parentId: null,
    kindId: 'nk-1',
    name: 'Раздел А',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'tn-2',
    parentId: null,
    kindId: 'nk-1',
    name: 'Раздел Б',
    mode: 'always',
    presetFields: {},
    sortOrder: 1,
  },
];
const WORKFLOW = {
  stages: [
    { id: 'st-1', name: 'Старт', color: 'neutral', systemState: 'waiting', isInitial: true },
    { id: 'st-2', name: 'Работа', color: 'info', systemState: 'active', isInitial: false },
  ],
  transitions: [
    {
      id: 'tr-1',
      name: 'В работу',
      fromStageId: 'st-1',
      toStageId: 'st-2',
      form: { enabled: false, sections: [] },
      rules: { conditions: [], validators: [], steps: [] },
    },
  ],
  actions: [],
} as unknown as WorkflowDocument;
const TASK_TYPES: ProcessType[] = [
  {
    id: 'tt-1',
    name: 'Проектная задача',
    category: 'task',
    archivedAt: null,
    workflowId: 'wf-t1',
  } as ProcessType,
];

/** Создаёт черновик схемы проекта для холста. */
const makeScheme = (): ProjectSchemeDocument => ({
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
  cards: [
    {
      id: 'c1',
      areaId: 'area-1',
      typeId: 'tt-1',
      name: 'Проектная задача',
      title: { kind: 'literal', value: 'Проектная задача' },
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
      id: 'e1',
      mode: 'auto',
      source: { kind: 'project_stage', stageId: 'st-1' },
      target: { kind: 'card', cardId: 'c1' },
      enabled: true,
    },
  ],
  milestones: [],
});

/** Рендерит ProjectSchemeEditor с QueryClientProvider. */
function renderEditor(overrides: Partial<React.ComponentProps<typeof ProjectSchemeEditor>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const props: React.ComponentProps<typeof ProjectSchemeEditor> = {
    fitKey: 'fit-1',
    projectTypeId: 'pt-1',
    workflow: WORKFLOW,
    folderTree: TREE,
    scheme: makeScheme(),
    nodeKinds: [{ id: 'nk-1', name: 'Кинда', actions: [] } as unknown as NodeKind],
    processTypes: TASK_TYPES,
    roles: [],
    readOnly: false,
    canManageWorkflow: true,
    dirty: false,
    onChange: vi.fn(),
    ...overrides,
  };
  return render(
    <QueryClientProvider client={qc}>
      <ProjectSchemeEditor {...props} />
    </QueryClientProvider>,
  );
}

describe('ProjectSchemeEditor — покрытие веток', () => {
  beforeEach(() => {
    openCardMock.mockReset();
    toastInfoMock.mockReset();
    lastCanvasProps = null;
  });
  afterEach(() => cleanup());

  it('обрабатывает панель инструментов, перетягивание, соединения, клики и ошибки валидации', () => {
    const onChange = vi.fn();
    const onErrorCountChange = vi.fn();
    renderEditor({ onChange, onErrorCountChange, firedCardIds: ['c1'] });
    expect(onErrorCountChange).toHaveBeenCalled();

    // Кнопки панели инструментов: карточка, связь, синхронизация областей.
    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.scheme.addCard }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cards: expect.arrayContaining([expect.objectContaining({ areaId: 'area-1' })]),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.scheme.addEdge }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ edges: expect.arrayContaining([expect.any(Object)]) }),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.scheme.syncAreas }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        areas: expect.arrayContaining([expect.objectContaining({ treeNodeId: 'tn-2' })]),
      }),
    );

    // Соединение: в начальный статус показывает подсказку, в st-2 добавляет связь-веху.
    lastCanvasProps?.onConnect?.({
      source: 'card:c1',
      target: 'st-1',
      sourceHandle: null,
      targetHandle: null,
    });
    expect(toastInfoMock).toHaveBeenCalledWith(
      ui.projectScheme.scheme.milestoneNoIncomingTransition,
    );
    lastCanvasProps?.onConnect?.({
      source: 'card:c1',
      target: 'st-2',
      sourceHandle: null,
      targetHandle: null,
    });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        edges: expect.arrayContaining([
          expect.objectContaining({ target: { kind: 'project_transition', transitionId: 'tr-1' } }),
        ]),
      }),
    );

    // Перетягивание обновляет displayedNodes, остановка сохраняет округлённую позицию.
    act(() =>
      lastCanvasProps?.onNodeDrag?.(
        {} as MouseEvent,
        { id: 'card:c1', position: { x: 44.6, y: 77.2 } } as Node,
        [],
      ),
    );
    expect(lastCanvasProps?.nodes.find((n) => n.id === 'card:c1')?.position).toEqual({
      x: 44.6,
      y: 77.2,
    });
    act(() =>
      lastCanvasProps?.onNodeDragStop?.(
        {} as MouseEvent,
        { id: 'card:c1', position: { x: 44.6, y: 77.2 } } as Node,
        [],
      ),
    );
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ cards: [expect.objectContaining({ position: { x: 24, y: 60 } })] }),
    );

    // Первый двойной клик по карточке внутри области включает правку области, второй открывает тип задачи.
    act(() =>
      lastCanvasProps?.onNodeDoubleClick?.({} as React.MouseEvent, { id: 'card:c1' } as Node),
    );
    act(() =>
      lastCanvasProps?.onNodeDoubleClick?.({} as React.MouseEvent, { id: 'card:c1' } as Node),
    );
    expect(openCardMock).toHaveBeenCalledWith({ kind: 'process-type', id: 'tt-1' });
    act(() =>
      lastCanvasProps?.onNodeClick?.({} as React.MouseEvent, { id: 'area:area-1' } as Node),
    );
    fireEvent.click(screen.getByRole('switch', { name: ui.projectScheme.scheme.collapseArea }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ areas: [expect.objectContaining({ collapsed: true })] }),
    );
    act(() => lastCanvasProps?.onEdgeClick?.({} as React.MouseEvent, { id: 'edge:e1' } as Edge));
    expect(screen.getByText(ui.projectScheme.scheme.edgeLabel)).toBeTruthy();
    act(() => lastCanvasProps?.onPaneClick?.());
    expect(screen.queryByText(ui.projectScheme.scheme.edgeLabel)).toBeNull();
  });

  it('в режиме readOnly блокирует мутации и оставляет переключатель области disabled', () => {
    const onChange = vi.fn();
    renderEditor({ readOnly: true, canManageWorkflow: false, onChange });

    lastCanvasProps?.onConnect?.({
      source: 'card:c1',
      target: 'st-2',
      sourceHandle: null,
      targetHandle: null,
    });
    act(() =>
      lastCanvasProps?.onNodeDrag?.(
        {} as MouseEvent,
        { id: 'card:c1', position: { x: 100, y: 100 } } as Node,
        [],
      ),
    );
    act(() =>
      lastCanvasProps?.onNodeDragStop?.(
        {} as MouseEvent,
        { id: 'card:c1', position: { x: 100, y: 100 } } as Node,
        [],
      ),
    );
    lastCanvasProps?.onNodeDoubleClick?.({} as React.MouseEvent, { id: 'card:c1' } as Node);
    expect(onChange).not.toHaveBeenCalled();
    expect(openCardMock).not.toHaveBeenCalled();

    act(() =>
      lastCanvasProps?.onNodeClick?.({} as React.MouseEvent, { id: 'area:area-1' } as Node),
    );
    const sw = screen.getByRole<HTMLButtonElement>('switch', {
      name: ui.projectScheme.scheme.collapseArea,
    });
    expect(sw.disabled).toBe(true);
  });
});
