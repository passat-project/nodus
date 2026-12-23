// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDetail, WorkflowDocument } from '@nodus/contracts';

import { START_EDGE_ID, START_NODE_ID } from '../../../../shared/flow/route-graph.js';
import { useRouteDocStore } from '../../model/route-doc-store.js';
import type { RouteCanvasOverlay } from './route-editor-overlay.types.js';
import { RouteCanvas } from './route-canvas.js';

/** Захваченные пропсы `FlowCanvas` для прямой проверки всех коллбэков холста и overlay. */
let capturedProps: Record<string, unknown> = {};

vi.mock('../../../../shared/flow/flow-canvas.js', () => ({
  FlowCanvas: (props: Record<string, unknown>) => {
    capturedProps = props;
    return <div data-testid="flow-canvas">{props.controls as React.ReactNode}</div>;
  },
}));

const DOC: WorkflowDocument = {
  stages: [
    {
      id: 'st-1',
      code: null,
      name: 'Подготовка',
      color: 'neutral',
      systemState: 'backlog',
      outcome: null,
      resultIssued: false,
      readOnlyFields: [],
      isInitial: true,
      sortOrder: 0,
    },
    {
      id: 'st-2',
      code: null,
      name: 'В работе',
      color: 'info',
      systemState: 'active',
      outcome: null,
      resultIssued: false,
      readOnlyFields: [],
      isInitial: false,
      sortOrder: 1,
    },
  ],
  transitions: [
    {
      id: 'tr-1',
      code: null,
      name: 'В работу',
      fromStageId: 'st-1',
      toStageId: 'st-2',
      display: 'primary',
      intent: 'action',
      sortOrder: 0,
      rules: { conditions: [], validators: [], steps: [] },
      form: { enabled: false, sections: [] },
      press: null,
    },
  ],
  actions: [
    {
      id: 'act-1',
      code: null,
      name: 'Дополнить',
      stageId: 'st-1',
      display: 'button',
      intent: 'service',
      sortOrder: 0,
      rules: { conditions: [], validators: [], steps: [] },
      form: { enabled: false, sections: [] },
    },
  ],
  rules: [],
  layout: {
    stages: { 'st-1': { x: 0, y: 0 }, 'st-2': { x: 240, y: 0 } },
    transitions: {},
  },
  creation: null,
};

const WORKFLOW: WorkflowDetail = {
  id: 'wf-1',
  typeIds: [],
  version: 1,
  publishedAt: null,
  publishedBy: null,
  document: DOC,
  stageEntityCounts: {},
};

/** Создаёт мок внешнего слоя схемы проекта (`RouteCanvasOverlay`). */
function makeOverlay(): RouteCanvasOverlay {
  return {
    nodes: [{ id: 'card:c1', type: 'schemeCard', position: { x: 10, y: 120 }, data: {} }],
    edges: [{ id: 'scheme-edge:e1', source: 'card:c1', target: 'st-2' }],
    extraNodeTypes: {},
    extraEdgeTypes: {},
    ownsNode: (id) => id.startsWith('card:') || id.startsWith('area:'),
    ownsEdge: (id) => id.startsWith('scheme-edge:'),
    decorateEdge: (edge) => ({ ...edge, data: { ...edge.data, milestoneBadge: 'Веха' } }),
    onNodeDrag: vi.fn(),
    onNodeDragStop: vi.fn(),
    onConnect: vi.fn((c) => c.source === 'card:c1'),
    isValidConnection: vi.fn((c) => (c.source === 'card:c1' ? true : null)),
    onDelete: vi.fn(),
    onNodeClick: vi.fn((n) => n.id === 'card:c1'),
    onNodeDoubleClick: vi.fn(),
    onEdgeClick: vi.fn((e) => e.id === 'scheme-edge:e1'),
    onClearSelection: vi.fn(),
  };
}

describe('RouteCanvas с подключаемым слоем схемы проекта (ADR-0065)', () => {
  beforeEach(() => {
    capturedProps = {};
    useRouteDocStore.getState().load(WORKFLOW);
  });

  it('склеивает узлы и рёбра overlay, маршрутизирует drag/connect/reconnect/delete/click и горячие клавиши', () => {
    const overlay = makeOverlay();
    const onTidy = vi.fn();
    const onOpenCreation = vi.fn();

    render(
      <RouteCanvas
        workflow={WORKFLOW}
        category="project"
        editable
        problemStageIds={new Set()}
        overlay={overlay}
        onTidy={onTidy}
        onOpenCreation={onOpenCreation}
      />,
    );

    const nodes = capturedProps.nodes as { id: string }[];
    const edges = capturedProps.edges as { id: string; data?: Record<string, unknown> }[];
    expect(nodes.some((n) => n.id === 'card:c1')).toBe(true);
    expect(edges.some((e) => e.id === 'scheme-edge:e1')).toBe(true);
    expect(edges.find((e) => e.id === 'tr-1')?.data?.milestoneBadge).toBe('Веха');

    // Drag узла overlay делегируется в overlay, drag статуса маршрута обновляет позицию в сторе.
    const onNodeDrag = capturedProps.onNodeDrag as (e: unknown, n: unknown) => void;
    const onNodeDragStop = capturedProps.onNodeDragStop as (e: unknown, n: unknown) => void;
    act(() => {
      onNodeDrag({}, { id: 'card:c1', type: 'schemeCard', position: { x: 50, y: 80 } });
      onNodeDragStop({}, { id: 'card:c1', type: 'schemeCard', position: { x: 50, y: 80 } });
      onNodeDrag({}, { id: 'st-1', type: 'status', position: { x: 30, y: 40 } });
      onNodeDragStop({}, { id: 'st-1', type: 'status', position: { x: 30, y: 40 } });
    });
    expect(overlay.onNodeDrag).toHaveBeenCalledWith('card:c1', { x: 50, y: 80 });
    expect(overlay.onNodeDragStop).toHaveBeenCalledWith('card:c1', { x: 50, y: 80 });
    expect(useRouteDocStore.getState().document.layout?.stages['st-1']).toEqual({ x: 30, y: 40 });

    // Connect / isValidConnection / Reconnect: overlay перехватывает свои связи и защищает стор от area/card.
    const onConnect = capturedProps.onConnect as (c: Record<string, unknown>) => void;
    const isValid = capturedProps.isValidConnection as (c: Record<string, unknown>) => boolean;
    const onReconnect = capturedProps.onReconnect as (
      edge: Record<string, unknown>,
      c: Record<string, unknown>,
    ) => void;
    expect(isValid({ source: 'card:c1', target: 'st-2' })).toBe(true);
    expect(isValid({ source: 'st-1', target: 'st-2' })).toBe(true);
    expect(isValid({ source: 'st-1', target: START_NODE_ID })).toBe(false);
    act(() => {
      onConnect({ source: 'card:c1', target: 'st-2' });
      onConnect({ source: 'area:a1', target: 'st-2' });
      onConnect({ source: START_NODE_ID, target: 'st-2' });
      onConnect({ source: 'st-2', target: 'st-1', sourceHandle: 'right', targetHandle: 'left' });
      onReconnect({ id: 'scheme-edge:e1' }, { source: 'card:c1', target: 'st-1' });
      onReconnect({ id: START_EDGE_ID }, { source: START_NODE_ID, target: 'st-1' });
      onReconnect({ id: 'tr-1' }, { source: 'st-1', target: 'st-2' });
    });
    expect(overlay.onConnect).toHaveBeenCalled();

    // Click / DoubleClick / PaneClick / Delete.
    const onNodeClick = capturedProps.onNodeClick as (e: unknown, n: unknown) => void;
    const onNodeDoubleClick = capturedProps.onNodeDoubleClick as (e: unknown, n: unknown) => void;
    const onEdgeClick = capturedProps.onEdgeClick as (e: unknown, edge: unknown) => void;
    const onPaneClick = capturedProps.onPaneClick as () => void;
    const onDelete = capturedProps.onDelete as (p: { nodes: unknown[]; edges: unknown[] }) => void;
    act(() => {
      onNodeClick({}, { id: 'card:c1', type: 'schemeCard' });
      onNodeDoubleClick({}, { id: 'card:c1', type: 'schemeCard' });
      onNodeClick({}, { id: 'st-1', type: 'status' });
      onNodeClick({}, { id: START_NODE_ID, type: 'start' });
      onEdgeClick({}, { id: 'scheme-edge:e1' });
      onEdgeClick({}, { id: 'tr-1' });
      onPaneClick();
      onDelete({
        nodes: [{ id: 'card:c1', type: 'schemeCard' }],
        edges: [{ id: 'scheme-edge:e1' }, { id: 'tr-1' }],
      });
    });
    expect(onOpenCreation).toHaveBeenCalledTimes(1);
    expect(overlay.onNodeDoubleClick).toHaveBeenCalledTimes(1);
    expect(overlay.onDelete).toHaveBeenCalledTimes(1);

    // Кнопка «Упорядочить» и клавиатурные сочетания Ctrl+Z / Ctrl+Y / Delete на действии.
    const tidyBtn = screen.getByRole('button', { name: /Упорядочить/i });
    fireEvent.click(tidyBtn);
    expect(onTidy).toHaveBeenCalledTimes(1);

    act(() => {
      useRouteDocStore.getState().select({ kind: 'action', id: 'act-1' });
    });
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(useRouteDocStore.getState().document.actions).toHaveLength(0);
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(useRouteDocStore.getState().document.actions).toHaveLength(1);
    fireEvent.keyDown(document.body, { key: 'y', ctrlKey: true });
    expect(useRouteDocStore.getState().document.actions).toHaveLength(0);
  });

  it('для задач клик по старту выделяет StartPanel, двойной клик открывает форму, а connect создаёт ветку старта (#1808)', () => {
    const onOpenCreation = vi.fn();
    render(
      <RouteCanvas
        workflow={WORKFLOW}
        category="task"
        editable
        problemStageIds={new Set()}
        onTidy={vi.fn()}
        onOpenCreation={onOpenCreation}
      />,
    );

    const onNodeClick = capturedProps.onNodeClick as (e: unknown, n: unknown) => void;
    const onNodeDoubleClick = capturedProps.onNodeDoubleClick as (e: unknown, n: unknown) => void;
    const onConnect = capturedProps.onConnect as (c: Record<string, unknown>) => void;

    act(() => {
      onNodeClick({}, { id: START_NODE_ID, type: 'start' });
    });
    expect(useRouteDocStore.getState().selection).toEqual({ kind: 'start', id: START_NODE_ID });
    expect(onOpenCreation).not.toHaveBeenCalled();

    act(() => {
      onNodeDoubleClick({}, { id: START_NODE_ID, type: 'start' });
    });
    expect(onOpenCreation).toHaveBeenCalledTimes(1);

    act(() => {
      onConnect({ source: START_NODE_ID, target: 'st-2' });
    });
    const branches = useRouteDocStore.getState().document.startBranches ?? [];
    expect(branches).toHaveLength(1);
    expect(branches[0]!.toStageId).toBe('st-2');
    expect(useRouteDocStore.getState().selection).toEqual({
      kind: 'start_branch',
      id: branches[0]!.id,
    });
  });
});
