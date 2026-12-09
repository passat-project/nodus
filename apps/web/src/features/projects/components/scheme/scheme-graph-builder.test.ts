import { describe, expect, it } from 'vitest';
import type {
  FolderTreeNode,
  NodeKind,
  ProcessType,
  ProjectSchemeDocument,
  ProjectTypeRole,
  WorkflowDocument,
} from '@nodus/contracts';

import {
  buildProjectSchemeFlowGraph,
  schemeAssigneeLabel,
  schemeDeadlineLabel,
  syncAreasFromFolderTree,
} from './scheme-graph-builder.js';

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const TR1 = '00000000-0000-4000-8000-000000000003';
const K1 = '00000000-0000-4000-8000-000000000010';
const TT1 = '00000000-0000-4000-8000-000000000020';
const ROLE_FIELD = '00000000-0000-4000-8000-000000000030';

const TREE: FolderTreeNode[] = [
  {
    id: 'tn_1',
    parentId: null,
    kindId: K1,
    name: 'Ветка А',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
];

const KINDS = [{ id: K1, name: 'Папка', icon: 'folder', color: 'blue' }] as NodeKind[];
const TYPES = [
  { id: TT1, name: 'Рабочая задача', category: 'task', archivedAt: null },
] as ProcessType[];
const ROLES: ProjectTypeRole[] = [
  {
    id: 'r1',
    fieldId: ROLE_FIELD,
    name: 'Ведущий специалист',
    source: { kind: 'none' },
    showInForm: true,
  },
];

const WORKFLOW: WorkflowDocument = {
  stages: [
    {
      id: S1,
      code: null,
      name: 'В работе',
      color: 'info',
      systemState: 'active',
      outcome: null,
      resultIssued: false,
      readOnlyFields: [],
      isInitial: true,
      sortOrder: 0,
    },
    {
      id: S2,
      code: null,
      name: 'Завершён',
      color: 'success',
      systemState: 'closed',
      outcome: 'success',
      resultIssued: false,
      readOnlyFields: [],
      isInitial: false,
      sortOrder: 1,
    },
  ],
  transitions: [
    {
      id: TR1,
      code: null,
      name: 'Закрыть',
      fromStageId: S1,
      toStageId: S2,
      display: 'primary',
      intent: 'action',
      sortOrder: 0,
      rules: { conditions: [], validators: [], steps: [] },
      form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      press: null,
    },
  ],
  actions: [],
  rules: [],
  layout: { stages: {}, transitions: {} },
};

const makeTestCard = (
  id: string,
  name: string,
  y: number,
  deadline: ProjectSchemeDocument['cards'][number]['deadline'] = { kind: 'none' },
): ProjectSchemeDocument['cards'][number] => ({
  id,
  areaId: 'a1',
  typeId: TT1,
  name,
  title: { kind: 'literal', value: name },
  description: null,
  fields: [],
  deadline,
  assignee: { kind: 'project_type_role', fieldId: ROLE_FIELD },
  createdBy: 'scheme',
  quantity: { kind: 'single' },
  place: 'area_folder',
  joinMode: 'all',
  condition: null,
  enabled: true,
  portsCollapsed: true,
  position: { x: 24, y },
});

describe('scheme-graph-builder (#38 Ф4)', () => {
  it('syncAreasFromFolderTree добавляет недостающие области и сохраняет существующие позиции', () => {
    const empty: ProjectSchemeDocument = { areas: [], cards: [], edges: [], milestones: [] };
    const synced = syncAreasFromFolderTree(empty, TREE);
    expect(synced.areas).toHaveLength(1);
    expect(synced.areas[0]?.treeNodeId).toBe('tn_1');

    const moved: ProjectSchemeDocument = {
      ...synced,
      areas: [{ ...synced.areas[0]!, position: { x: 500, y: 400 } }],
    };
    const resynced = syncAreasFromFolderTree(moved, TREE);
    expect(resynced.areas[0]?.position).toEqual({ x: 500, y: 400 });
  });

  it('buildProjectSchemeFlowGraph собирает статусы (current/passed), области, карточки, связи и вехи', () => {
    const scheme: ProjectSchemeDocument = {
      areas: [
        {
          id: 'a1',
          treeNodeId: 'tn_1',
          condition: null,
          collapsed: false,
          position: { x: 40, y: 200 },
        },
      ],
      cards: [makeTestCard('c1', 'Работа 1', 64, { kind: 'workdays', days: 3 })],
      edges: [
        {
          id: 'e1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR1 },
          enabled: true,
        },
      ],
      milestones: [{ transitionId: TR1, autoApply: true }],
    };

    const graph = buildProjectSchemeFlowGraph({
      workflow: WORKFLOW,
      folderTree: TREE,
      scheme,
      nodeKinds: KINDS,
      processTypes: TYPES,
      roles: ROLES,
      problems: [],
      selectedId: null,
      readOnly: false,
      currentStageId: S2,
      passedStageIds: [S1],
      completedCardIds: ['c1'],
    });

    const passedStage = graph.nodes.find((n) => n.id === S1);
    expect((passedStage?.data as { passed?: boolean })?.passed).toBe(true);
    const cardNode = graph.nodes.find((n) => n.id === 'card:c1');
    expect((cardNode?.data as { completed?: boolean; isStartCard?: boolean })?.completed).toBe(
      true,
    );
    expect((cardNode?.data as { isStartCard?: boolean })?.isStartCard).toBe(true);
    expect(schemeAssigneeLabel(scheme.cards[0]!, ROLES)).toBe('Ведущий специалист');
    expect(schemeDeadlineLabel(scheme.cards[0]!)).toBe('+3 дн.');

    const milestoneTrEdge = graph.edges.find((e) => e.id === TR1);
    expect(String((milestoneTrEdge?.data as { label?: string })?.label)).toContain('⚡');

    // При сворачивании области карточка скрывается, а связь переподключается от области.
    const collapsed = buildProjectSchemeFlowGraph({
      workflow: WORKFLOW,
      folderTree: TREE,
      scheme: { ...scheme, areas: [{ ...scheme.areas[0]!, collapsed: true }] },
      nodeKinds: KINDS,
      processTypes: TYPES,
      roles: ROLES,
      problems: [],
      selectedId: null,
      readOnly: false,
    });
    expect(collapsed.nodes.find((n) => n.id === 'card:c1')).toBeUndefined();
    expect(collapsed.edges.find((e) => e.id === 'edge:e1')?.source).toBe('area:a1');
  });

  it('скрывает внутренние связи свёрнутой области, блокирует клики карточек вне правки и поднимает zIndex раскрытых статусов', () => {
    const scheme: ProjectSchemeDocument = {
      areas: [
        {
          id: 'a1',
          treeNodeId: 'tn_1',
          condition: null,
          collapsed: false,
          position: { x: 40, y: 200 },
        },
      ],
      cards: [makeTestCard('c1', 'Работа 1', 60), makeTestCard('c2', 'Работа 2', 196)],
      edges: [
        {
          id: 'e_inner',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c2' },
          enabled: true,
        },
        {
          id: 'e_out',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR1 },
          targetHandle: 'b2',
          enabled: true,
        },
      ],
      milestones: [],
    };

    // Вне режима правки области карточки не ловят клики и не выделяются.
    const lockedGraph = buildProjectSchemeFlowGraph({
      workflow: WORKFLOW,
      folderTree: TREE,
      scheme,
      nodeKinds: KINDS,
      processTypes: TYPES,
      roles: ROLES,
      problems: [],
      selectedId: null,
      readOnly: false,
      editingAreaId: null,
      expandedCardIds: new Set(['c1']),
    });
    const lockedCard = lockedGraph.nodes.find((n) => n.id === 'card:c1');
    expect(lockedCard?.selectable).toBe(false);
    expect(lockedCard?.draggable).toBe(false);
    expect(lockedCard?.style).toEqual({ pointerEvents: 'none' });
    // Занятый порт статуса `b2` подмешан в StatusNode S2.
    const stageS2 = lockedGraph.nodes.find((n) => n.id === S2);
    expect((stageS2?.data as { ports?: string[] })?.ports).toContain('b2');

    // В режиме правки области раскрытая карточка получает zIndex: 60 поверх остальных карточек.
    const editingGraph = buildProjectSchemeFlowGraph({
      workflow: WORKFLOW,
      folderTree: TREE,
      scheme,
      nodeKinds: KINDS,
      processTypes: TYPES,
      roles: ROLES,
      problems: [],
      selectedId: null,
      readOnly: false,
      editingAreaId: 'a1',
      expandedCardIds: new Set(['c1']),
    });
    expect(editingGraph.nodes.find((n) => n.id === 'card:c1')?.zIndex).toBe(60);
    expect(editingGraph.nodes.find((n) => n.id === 'card:c2')?.zIndex).toBe(20);

    // В свёрнутом виде внутренняя связь `e_inner` скрыта полностью (0 self-loop), а внешняя `e_out` осталась.
    const collapsed = buildProjectSchemeFlowGraph({
      workflow: WORKFLOW,
      folderTree: TREE,
      scheme: { ...scheme, areas: [{ ...scheme.areas[0]!, collapsed: true }] },
      nodeKinds: KINDS,
      processTypes: TYPES,
      roles: ROLES,
      problems: [],
      selectedId: null,
      readOnly: false,
    });
    expect(collapsed.edges.find((e) => e.id === 'edge:e_inner')).toBeUndefined();
    expect(collapsed.edges.find((e) => e.id === 'edge:e_out')).toBeDefined();
    const areaNode = collapsed.nodes.find((n) => n.id === 'area:a1');
    expect(areaNode?.data as { hasIncoming?: boolean; hasOutgoing?: boolean }).toMatchObject({
      hasIncoming: false,
      hasOutgoing: true,
    });
  });
});
