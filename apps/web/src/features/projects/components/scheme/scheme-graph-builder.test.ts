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
      cards: [
        {
          id: 'c1',
          areaId: 'a1',
          typeId: TT1,
          name: 'Работа 1',
          title: { kind: 'literal', value: 'Работа 1' },
          description: null,
          fields: [],
          deadline: { kind: 'workdays', days: 3 },
          assignee: { kind: 'project_type_role', fieldId: ROLE_FIELD },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 20, y: 64 },
        },
      ],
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
});
