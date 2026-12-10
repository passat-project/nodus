import { describe, expect, it } from 'vitest';
import type {
  FolderTreeNode,
  NodeKind,
  ProcessType,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
  ProjectTypeRole,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import {
  applyLocalCollapsedAreas,
  applySchemeNodePosition,
  buildConnectedCardEdge,
  buildConnectedSchemeEdge,
  buildDefaultSchemeEdge,
  canToggleMilestoneAutoForTransition,
  remapSchemeTempWorkflowIds,
  resolveSchemeEdgeSelection,
  resolveSchemeNodeSelection,
} from './scheme-connect-helpers.js';
import {
  collectProtectedAreaIds,
  defaultCardForType,
  schemeAssigneeLabel,
  schemeEdgeLabel,
  syncAreasFromFolderTree,
  validateSchemeDraft,
} from './scheme-graph-helpers.js';

/** Фикстура маршрута проекта со статусами, переходом и действием. */
const WORKFLOW = {
  stages: [
    { id: 'st-1', name: 'Старт', color: 'neutral', systemState: 'waiting', isInitial: true },
    {
      id: 'st-2',
      name: 'В работе',
      color: 'info',
      systemState: 'active',
      isInitial: false,
      resultIssued: false,
    },
  ],
  transitions: [
    {
      id: 'tr-1',
      name: 'Запустить',
      fromStageId: 'st-1',
      toStageId: 'st-2',
      form: { enabled: false, sections: [] },
      press: false,
      rules: { conditions: [], validators: [], steps: [] },
    },
  ],
  actions: [{ id: 'act-1', name: 'Действие проекта' }],
} as unknown as WorkflowDocument;

/** Создаёт фикстуру карточки схемы. */
const makeCard = (id: string, areaId: string | null = 'area-1'): ProjectSchemeCard => ({
  ...defaultCardForType({
    areaId,
    taskType: { id: 'tt-1', name: 'Тип' } as ProcessType,
    existingCount: 0,
  }),
  id,
});

/** Создаёт базовый документ схемы проекта. */
const makeScheme = (): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'area-1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: 10, y: 20 },
      width: 280,
      height: 200,
    },
    {
      id: 'area-2',
      treeNodeId: 'tn-2',
      condition: null,
      collapsed: true,
      position: { x: 300, y: 20 },
      width: 280,
      height: 200,
    },
  ],
  cards: [makeCard('c1', 'area-1'), makeCard('c2', null)],
  edges: [],
  milestones: [],
});

describe('scheme-connect-helpers — покрытие веток', () => {
  it('buildDefaultSchemeEdge покрывает пустой граф, 2 карточки и 1 карточку с переходом', () => {
    const base = makeScheme();
    expect(buildDefaultSchemeEdge({ ...base, cards: [] }, WORKFLOW)).toBeNull();
    expect(buildDefaultSchemeEdge({ ...base, cards: [base.cards[0]!] }, null)).toBeNull();
    expect(buildDefaultSchemeEdge(base, WORKFLOW)?.target).toEqual({ kind: 'card', cardId: 'c2' });
    expect(buildDefaultSchemeEdge({ ...base, cards: [base.cards[0]!] }, WORKFLOW)?.target).toEqual({
      kind: 'project_transition',
      transitionId: 'tr-1',
    });
  });

  it('applyLocalCollapsedAreas и applySchemeNodePosition работают только на своих сущностях', () => {
    const base = makeScheme();
    expect(applyLocalCollapsedAreas(base, false, { 'area-1': true })).toBe(base);
    expect(applyLocalCollapsedAreas(base, true, {})).toBe(base);
    const collapsed = applyLocalCollapsedAreas(base, true, { 'area-1': true });
    expect(collapsed.areas[0]!.collapsed).toBe(true);
    expect(collapsed.areas[1]!.collapsed).toBe(true);

    expect(
      applySchemeNodePosition(base, 'area:area-1', { x: 99, y: 88 })?.areas[0]!.position,
    ).toEqual({ x: 99, y: 88 });
    // Карточка на уровне проекта (c2) вне границ папок сохраняет точные координаты,
    // при переносе внутрь раскрытой области area-1 переходит в неё (#1377),
    // а карточка в области (c1) подстраивает контур области.
    const freeMoved = applySchemeNodePosition(base, 'card:c2', { x: 500, y: 300 });
    expect(freeMoved?.cards[1]!.areaId).toBeNull();
    expect(freeMoved?.cards[1]!.position).toEqual({ x: 500, y: 300 });
    const droppedIntoArea = applySchemeNodePosition(base, 'card:c2', { x: 55, y: 66 });
    expect(droppedIntoArea?.cards[1]!.areaId).toBe('area-1');
    expect(droppedIntoArea?.cards[1]!.position).toEqual({ x: 49, y: 60 });
    const fitted = applySchemeNodePosition(base, 'card:c1', { x: 55, y: 66 });
    expect(fitted?.cards[0]!.position).toEqual({ x: 24, y: 60 });
    expect(fitted?.areas[0]!.position).toEqual({ x: 41, y: 26 });
    expect(applySchemeNodePosition(base, 'st-1', { x: 0, y: 0 })).toBeNull();
  });

  it('buildConnectedSchemeEdge, buildConnectedCardEdge и выбор элементов инспектора', () => {
    expect(buildConnectedSchemeEdge(null, 'card:c1', WORKFLOW)).toBeNull();
    expect(buildConnectedSchemeEdge('card:c1', 'card:c1', WORKFLOW)).toBeNull();
    expect(buildConnectedSchemeEdge('area:area-1', 'card:c1', WORKFLOW)).toBeNull();
    expect(buildConnectedCardEdge('card:c1', 'card:c2')).toMatchObject({
      source: { kind: 'card', cardId: 'c1' },
      target: { kind: 'card', cardId: 'c2' },
    });
    expect(buildConnectedCardEdge('card:c1', 'st-1')).toBeNull();

    expect(resolveSchemeNodeSelection('area:area-1')).toEqual({ kind: 'area', id: 'area-1' });
    expect(resolveSchemeNodeSelection('card:c1')).toEqual({ kind: 'card', id: 'c1' });
    expect(resolveSchemeNodeSelection('st-1')).toBeNull();
    expect(resolveSchemeEdgeSelection('edge:e1', WORKFLOW)).toEqual({ kind: 'edge', id: 'e1' });
    expect(resolveSchemeEdgeSelection('tr-1', WORKFLOW)).toEqual({
      kind: 'transition',
      id: 'tr-1',
    });
    expect(resolveSchemeEdgeSelection('unknown', WORKFLOW)).toBeNull();
  });

  it('remapSchemeTempWorkflowIds и canToggleMilestoneAutoForTransition покрывают все ветки', () => {
    const scheme: ProjectSchemeDocument = {
      ...makeScheme(),
      edges: [
        {
          id: 'e-tr',
          mode: 'by_button',
          source: { kind: 'project_transition', transitionId: 'new:tr' },
          target: { kind: 'card', cardId: 'c1' },
          enabled: true,
        },
        {
          id: 'e-act',
          mode: 'by_button',
          source: { kind: 'project_action', actionId: 'new:act' },
          target: { kind: 'card', cardId: 'c2' },
          enabled: true,
        },
      ],
      milestones: [{ transitionId: 'tr-1', autoApply: true }],
    };

    expect(remapSchemeTempWorkflowIds(scheme, undefined)).toBe(scheme);
    const remapped = remapSchemeTempWorkflowIds(scheme, {
      stages: {},
      transitions: { 'new:tr': 'tr-uuid' },
      actions: { 'new:act': 'act-uuid' },
    });
    expect(remapped.edges[0]!.source).toEqual({
      kind: 'project_transition',
      transitionId: 'tr-uuid',
    });
    expect(remapped.edges[1]!.source).toEqual({ kind: 'project_action', actionId: 'act-uuid' });

    expect(
      canToggleMilestoneAutoForTransition({
        transitionId: 'missing',
        workflow: WORKFLOW,
        scheme,
        canManageWorkflow: false,
      }),
    ).toBe(false);
    expect(
      canToggleMilestoneAutoForTransition({
        transitionId: 'tr-1',
        workflow: WORKFLOW,
        scheme,
        canManageWorkflow: false,
      }),
    ).toBe(true);
    expect(
      canToggleMilestoneAutoForTransition({
        transitionId: 'tr-1',
        workflow: WORKFLOW,
        scheme: { ...scheme, milestones: [] },
        canManageWorkflow: false,
      }),
    ).toBe(true);
  });
});

describe('scheme-graph-helpers — покрытие веток', () => {
  it('syncAreasFromFolderTree сохраняет существующую область и возвращает исходник при пустом дереве', () => {
    const base = makeScheme();
    expect(syncAreasFromFolderTree(base, null)).toBe(base);
    expect(syncAreasFromFolderTree(base, [])).toBe(base);
    const tree: FolderTreeNode[] = [
      {
        id: 'tn-1',
        parentId: null,
        kindId: 'nk-1',
        name: 'Узел 1',
        mode: 'always',
        presetFields: {},
        sortOrder: 0,
      },
    ];
    const next = syncAreasFromFolderTree(base, tree);
    expect(next.areas).toHaveLength(1);
    expect(next.areas[0]).toBe(base.areas[0]);
  });

  it('schemeAssigneeLabel и schemeEdgeLabel покрывают встроенные роли и источники связей', () => {
    const card = makeScheme().cards[0]!;
    const roles: ProjectTypeRole[] = [];
    expect(
      schemeAssigneeLabel(
        { ...card, assignee: { kind: 'project_role', role: 'assistant' } },
        roles,
      ),
    ).toBe(ui.projectScheme.roles.builtinAssistant);
    expect(
      schemeAssigneeLabel(
        { ...card, assignee: { kind: 'project_role', role: 'participant' } },
        roles,
      ),
    ).toBe(ui.projectScheme.roles.builtinParticipant);
    expect(
      schemeAssigneeLabel({ ...card, assignee: { kind: 'project_role', role: 'observer' } }, roles),
    ).toBe(ui.projectScheme.roles.builtinObserver);
    expect(
      schemeAssigneeLabel(
        { ...card, assignee: { kind: 'project_type_role', fieldId: 'none' } },
        roles,
      ),
    ).toBe(ui.projectScheme.scheme.assigneeTypeRole);

    const ss = ui.projectScheme.scheme;
    const edge = (source: ProjectSchemeEdge['source']): ProjectSchemeEdge => ({
      id: 'e',
      mode: 'auto',
      source,
      target: { kind: 'card', cardId: 'c1' },
      enabled: true,
    });
    expect(
      schemeEdgeLabel(edge({ kind: 'card', cardId: 'c1', trigger: 'completed' }), WORKFLOW),
    ).toBe(ss.triggers.completed);
    expect(schemeEdgeLabel(edge({ kind: 'project_stage', stageId: 'st-1' }), WORKFLOW)).toBe(
      'Старт',
    );
    expect(schemeEdgeLabel(edge({ kind: 'project_stage', stageId: 'x' }), WORKFLOW)).toBe(
      ss.edgeSourceProjectStage,
    );
    expect(
      schemeEdgeLabel(edge({ kind: 'project_transition', transitionId: 'tr-1' }), WORKFLOW),
    ).toBe('Запустить');
    expect(schemeEdgeLabel(edge({ kind: 'project_transition', transitionId: 'x' }), WORKFLOW)).toBe(
      ss.edgeSourceProjectTransition,
    );
    expect(schemeEdgeLabel(edge({ kind: 'project_action', actionId: 'act-1' }), WORKFLOW)).toBe(
      'Действие проекта',
    );
    expect(schemeEdgeLabel(edge({ kind: 'project_action', actionId: 'x' }), WORKFLOW)).toBe(
      ss.edgeSourceProjectAction,
    );
  });

  it('collectProtectedAreaIds и validateSchemeDraft корректно обрабатывают загрузку и ошибки', () => {
    const base = makeScheme();
    expect([...collectProtectedAreaIds(base, ['c1', 'c2'])]).toEqual(['area-1']);
    const common = {
      scheme: base,
      workflow: WORKFLOW,
      folderTree: null,
      roles: [] as ProjectTypeRole[],
      nodeKinds: [{ id: 'nk-1', actions: [{ id: 'fa-1', name: 'A' }] }] as unknown as NodeKind[],
      taskTypeFacts: new Map(),
      fieldDefs: [],
    };
    expect(validateSchemeDraft({ ...common, workflow: null, loading: false })).toEqual([]);
    expect(validateSchemeDraft({ ...common, loading: true })).toEqual([]);
    expect(validateSchemeDraft({ ...common, loading: false }).length).toBeGreaterThan(0);
  });
});
