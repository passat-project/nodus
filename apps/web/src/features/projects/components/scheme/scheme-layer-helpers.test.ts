import type { Connection, Edge, Node } from '@xyflow/react';
import type {
  ProcessType,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeProblem,
  WorkflowDocument,
} from '@nodus/contracts';
import { PROJECT_SCHEME_LIMITS, ui } from '@nodus/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applySchemeDragNodes,
  buildSchemeCanvasOverlay,
  canAddSchemeEdge,
  createNextSchemeCard,
  mapSchemeProblemsToBarItems,
  toggleSchemeMilestoneAuto,
} from './scheme-layer-helpers.js';

const toastInfoMock = vi.fn();
vi.mock('sonner', () => ({ toast: { info: (...args: unknown[]) => toastInfoMock(...args) } }));

/** Фикстура карточки работы для тестов хелперов слоя схемы. */
const makeCard = (id: string, areaId: string | null = 'a1'): ProjectSchemeCard => ({
  id,
  areaId,
  typeId: 'tt-1',
  name: `Работа ${id}`,
  title: { kind: 'literal', value: `Работа ${id}` },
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
  position: { x: 10, y: 20 },
});

/** Базовый черновик схемы проекта. */
const makeDraft = (): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: 0, y: 0 },
      width: 280,
      height: 200,
    },
  ],
  cards: [makeCard('c1'), makeCard('c2')],
  edges: [
    {
      id: 'e1',
      mode: 'auto',
      source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
      target: { kind: 'card', cardId: 'c2' },
      enabled: true,
    },
    {
      id: 'e2',
      mode: 'auto',
      source: { kind: 'project_stage', stageId: 'st-1' },
      target: { kind: 'card', cardId: 'c2' },
      enabled: true,
    },
  ],
  milestones: [],
});

/** Минимальный документ маршрута со статусами и переходом. */
const WORKFLOW = {
  stages: [
    { id: 'st-1', name: 'Старт', color: 'neutral', systemState: 'waiting', isInitial: true },
    { id: 'st-2', name: 'В работе', color: 'info', systemState: 'active', isInitial: false },
  ],
  transitions: [{ id: 'tr-1', name: 'Запуск', fromStageId: 'st-1', toStageId: 'st-2' }],
} as unknown as WorkflowDocument;

describe('scheme-layer-helpers', () => {
  beforeEach(() => toastInfoMock.mockReset());

  it('buildSchemeCanvasOverlay декорирует вехи, фильтрует владение и обрабатывает перетягивание/клики', () => {
    let draft = makeDraft();
    const setDrag = vi.fn();
    const setDraft = vi.fn((up: (p: ProjectSchemeDocument) => ProjectSchemeDocument) => {
      draft = up(draft);
    });
    const setSelected = vi.fn();
    const openTaskType = vi.fn();
    const overlay = buildSchemeCanvasOverlay({
      nodes: [],
      edges: [],
      draft,
      workflow: WORKFLOW,
      milestoneSet: new Set(['tr-1']),
      stageIds: new Set(['st-1', 'st-2']),
      readOnly: false,
      canManageWorkflow: true,
      setDrag,
      setDraft,
      setSelected,
      openTaskType,
    });

    // Декоратор вехи и предикаты владения узлами/рёбрами.
    expect(
      (
        overlay.decorateEdge({ id: 'tr-1', data: { label: 'Запуск' } } as unknown as Edge).data as {
          label: string;
        }
      ).label,
    ).toBe('⚡ Запуск');
    expect((overlay.decorateEdge({ id: 'tr-1' } as Edge).data as { label: string }).label).toBe(
      '⚡ ',
    );
    expect(
      (
        overlay.decorateEdge({ id: 'tr-other', data: { label: 'Нет' } } as unknown as Edge)
          .data as {
          label: string;
        }
      ).label,
    ).toBe('Нет');
    expect(overlay.ownsNode('area:a1')).toBe(true);
    expect(overlay.ownsNode('card:c1')).toBe(true);
    expect(overlay.ownsNode('st-1')).toBe(false);
    expect(overlay.ownsEdge('edge:e1')).toBe(true);
    expect(overlay.ownsEdge('tr-1')).toBe(false);

    // Перетягивание и остановка: Dynamo auto-fit подстраивает область вокруг карточки внутри неё.
    overlay.onNodeDrag('card:c1', { x: 15.6, y: 24.4 });
    expect(setDrag).toHaveBeenCalledWith({ id: 'card:c1', position: { x: 15.6, y: 24.4 } });
    overlay.onNodeDragStop('card:c1', { x: 15.6, y: 24.4 });
    expect(setDrag).toHaveBeenLastCalledWith(null);
    expect(draft.cards[0]!.position).toEqual({ x: 30, y: 64 });
    const before = draft;
    overlay.onNodeDragStop('unknown-id', { x: 5, y: 5 });
    expect(draft).toBe(before);

    // Клики и двойной клик: двойной клик по карточке не открывает маршрут (открытие — только в ПКМ-меню).
    expect(overlay.onNodeClick({ id: 'st-1' } as Node)).toBe(false);
    expect(overlay.onNodeClick({ id: 'card:c1' } as Node)).toBe(true);
    expect(setSelected).toHaveBeenLastCalledWith({ kind: 'card', id: 'c1' });
    overlay.onNodeDoubleClick({ id: 'card:c1' } as Node);
    overlay.onNodeDoubleClick({ id: 'card:missing' } as Node);
    expect(openTaskType).not.toHaveBeenCalled();
    expect(overlay.onEdgeClick({ id: 'tr-1' } as Edge)).toBe(false);
    expect(overlay.onEdgeClick({ id: 'edge:e1' } as Edge)).toBe(true);
    expect(setSelected).toHaveBeenLastCalledWith({ kind: 'edge', id: 'e1' });
    overlay.onClearSelection();
    expect(setSelected).toHaveBeenLastCalledWith(null);
  });

  it('buildSchemeCanvasOverlay проверяет допустимость связей, onConnect, onDelete и readOnly', () => {
    let draft = makeDraft();
    const setDrag = vi.fn();
    const setDraft = vi.fn((up: (p: ProjectSchemeDocument) => ProjectSchemeDocument) => {
      draft = up(draft);
    });
    const setSelected = vi.fn();
    const openTaskType = vi.fn();
    const baseParams = {
      nodes: [],
      edges: [],
      draft,
      workflow: WORKFLOW,
      milestoneSet: new Set<string>(),
      stageIds: new Set(['st-1', 'st-2']),
      setDrag,
      setDraft,
      setSelected,
      openTaskType,
    };
    const overlay = buildSchemeCanvasOverlay({
      ...baseParams,
      readOnly: false,
      canManageWorkflow: false,
    });

    expect(overlay.isValidConnection({ source: 'card:c1', target: 'card:c2' } as Connection)).toBe(
      true,
    );
    expect(overlay.isValidConnection({ source: 'card:c1', target: 'card:c1' } as Connection)).toBe(
      false,
    );
    expect(overlay.isValidConnection({ source: 'st-1', target: 'card:c1' } as Connection)).toBe(
      true,
    );
    expect(overlay.isValidConnection({ source: 'card:c1', target: 'st-2' } as Connection)).toBe(
      true,
    );
    expect(overlay.isValidConnection({ source: 'area:a1', target: 'card:c1' } as Connection)).toBe(
      false,
    );
    expect(overlay.isValidConnection({ source: 'st-1', target: 'st-2' } as Connection)).toBeNull();

    overlay.onNodeDoubleClick({ id: 'card:c1' } as Node);
    expect(openTaskType).not.toHaveBeenCalled();

    // Подсказка при отсутствии входящего перехода, невалидное и успешное соединение.
    expect(
      overlay.onConnect({
        source: 'card:c1',
        target: 'st-1',
        sourceHandle: null,
        targetHandle: null,
      }),
    ).toBe(true);
    expect(toastInfoMock).toHaveBeenCalledWith(
      ui.projectScheme.scheme.milestoneNoIncomingTransition,
    );
    expect(
      overlay.onConnect({
        source: 'area:a1',
        target: 'card:c1',
        sourceHandle: null,
        targetHandle: null,
      }),
    ).toBe(false);
    expect(
      overlay.onConnect({
        source: 'card:c1',
        target: 'card:c2',
        sourceHandle: null,
        targetHandle: null,
      }),
    ).toBe(true);
    expect(draft.edges).toHaveLength(3);

    // Удаление карточки чистит связанные рёбра; чужие узлы игнорируются.
    overlay.onDelete([{ id: 'st-1' } as Node], []);
    expect(draft.cards).toHaveLength(2);
    overlay.onDelete([{ id: 'card:c1' } as Node], [{ id: 'edge:e2' } as Edge]);
    expect(draft.cards.map((c) => c.id)).toEqual(['c2']);
    expect(draft.edges).toHaveLength(0);

    // В режиме readOnly мутации и соединения схемы заблокированы.
    const ro = buildSchemeCanvasOverlay({
      ...baseParams,
      draft,
      readOnly: true,
      canManageWorkflow: true,
    });
    expect(ro.isValidConnection({ source: 'card:c2', target: 'st-2' } as Connection)).toBe(false);
    expect(ro.isValidConnection({ source: 'st-1', target: 'st-2' } as Connection)).toBeNull();
    ro.onNodeDrag('card:c2', { x: 1, y: 1 });
    ro.onNodeDragStop('card:c2', { x: 1, y: 1 });
    expect(
      ro.onConnect({ source: 'st-1', target: 'card:c2', sourceHandle: null, targetHandle: null }),
    ).toBe(false);
    ro.onDelete([{ id: 'card:c2' } as Node], []);
    expect(draft.cards).toHaveLength(1);
  });

  it('mapSchemeProblemsToBarItems, toggleSchemeMilestoneAuto, applySchemeDragNodes, canAddSchemeEdge и createNextSchemeCard', () => {
    const draft = makeDraft();
    const clearRoute = vi.fn();
    const setSelected = vi.fn();
    const problems = [
      { code: 'missing_type', severity: 'error', elementKind: 'card', elementId: 'c1' },
      { code: 'broken_edge', severity: 'error', elementKind: 'edge', elementId: 'e1' },
      { code: 'missing_option', severity: 'warning', elementKind: 'area', elementId: 'a1' },
      { code: 'unknown_code', severity: 'warning', elementKind: 'scheme' },
    ] as unknown as ProjectSchemeProblem[];

    const items = mapSchemeProblemsToBarItems(problems, draft, clearRoute, setSelected);
    expect(items[3]!.message).toBe('unknown_code');
    items.forEach((it) => it.onSelect());
    expect(clearRoute).toHaveBeenCalledTimes(3);
    expect(setSelected).toHaveBeenCalledWith({ kind: 'card', id: 'c1' });
    expect(setSelected).toHaveBeenCalledWith({ kind: 'edge', id: 'e1' });
    expect(setSelected).toHaveBeenCalledWith({ kind: 'area', id: 'a1' });

    const withMs = toggleSchemeMilestoneAuto(draft, 'tr-1', true);
    expect(withMs.milestones).toEqual([{ transitionId: 'tr-1', autoApply: true }]);
    expect(toggleSchemeMilestoneAuto(withMs, 'tr-1', false).milestones).toEqual([]);

    const nodes = [{ id: 'card:c1', position: { x: 0, y: 0 }, data: {} } as Node];
    expect(applySchemeDragNodes(nodes, null)).toBe(nodes);
    expect(
      applySchemeDragNodes(nodes, { id: 'card:c1', position: { x: 50, y: 60 } })[0]!.position,
    ).toEqual({
      x: 50,
      y: 60,
    });

    expect(canAddSchemeEdge(draft, WORKFLOW)).toBe(true);
    const single = { ...draft, cards: [draft.cards[0]!], edges: [] };
    expect(canAddSchemeEdge(single, WORKFLOW)).toBe(true);
    expect(canAddSchemeEdge(single, null)).toBe(false);
    expect(
      canAddSchemeEdge(
        {
          ...draft,
          edges: Array.from({ length: PROJECT_SCHEME_LIMITS.edges }, () => draft.edges[0]!),
        },
        WORKFLOW,
      ),
    ).toBe(false);

    const tt = { id: 'tt-1', name: 'Задача' } as ProcessType;
    expect(createNextSchemeCard(draft, [], null)).toBeNull();
    // Без выделенной папки карточка создаётся вне папки (#1377).
    expect(createNextSchemeCard(draft, [tt], null)).toMatchObject({ areaId: null });
    expect(createNextSchemeCard(draft, [tt], { kind: 'card', id: 'c1' })).toMatchObject({
      areaId: null,
    });
    // При выделенной папке или в режиме правки папки — внутри неё.
    expect(createNextSchemeCard(draft, [tt], { kind: 'area', id: 'a1' })).toMatchObject({
      areaId: 'a1',
    });
    expect(createNextSchemeCard(draft, [tt], null, 'a1')).toMatchObject({ areaId: 'a1' });
    expect(createNextSchemeCard({ ...draft, areas: [] }, [tt], null)).toMatchObject({
      areaId: null,
    });
    expect(
      createNextSchemeCard(
        {
          ...draft,
          cards: Array.from({ length: PROJECT_SCHEME_LIMITS.cards }, () => draft.cards[0]!),
        },
        [tt],
        null,
      ),
    ).toBeNull();
  });
});
