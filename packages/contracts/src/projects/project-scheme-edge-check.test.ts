import { describe, expect, it } from 'vitest';

import type { FolderTreeNode } from './folder-tree.schemas.js';
import type { ProjectSchemeProblem, ProjectSchemeValidationFacts } from './project-scheme-check.js';
import { checkAutoCycles, checkSchemeEdge } from './project-scheme-edge-check.js';
import {
  projectSchemeDocumentSchema,
  type ProjectSchemeArea,
  type ProjectSchemeCard,
  type ProjectSchemeEdge,
} from './project-scheme.schemas.js';

/** Идентификаторы сущностей для модульных тестов проверки связей и циклов схемы. */
const TYPE_1 = '11111111-1111-4111-8111-111111111101';
const KIND_1 = '22222222-2222-4222-8222-222222222201';
const STAGE_1 = '33333333-3333-4333-8333-333333333301';
const STAGE_2 = '33333333-3333-4333-8333-333333333302';
const TR_1 = '44444444-4444-4444-8444-444444444401';
const T_STAGE = '55555555-5555-4555-8555-555555555501';
const T_TR = '66666666-6666-4666-8666-666666666601';
const T_ACT = '77777777-7777-4777-8777-777777777701';
const FIELD_1 = '88888888-8888-4888-8888-888888888801';
const FIELD_BAD = '99999999-9999-4999-8999-999999999999';

/** Собирает базовые факты среды и карты элементов для `checkSchemeEdge`. */
function makeContext() {
  const treeNode: FolderTreeNode = {
    id: 'node-1',
    parentId: null,
    kindId: KIND_1,
    name: 'Папка',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  };
  const area: ProjectSchemeArea = {
    id: 'area-1',
    treeNodeId: 'node-1',
    condition: null,
    collapsed: false,
    position: { x: 0, y: 0 },
  };
  const card: ProjectSchemeCard = {
    id: 'c1',
    areaId: 'area-1',
    typeId: TYPE_1,
    name: 'Задача',
    title: { kind: 'literal', value: 'Задача' },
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
    position: { x: 0, y: 0 },
  };
  const facts: ProjectSchemeValidationFacts = {
    folderTree: [treeNode],
    roles: [],
    projectStages: [
      { id: STAGE_1, isInitial: true },
      { id: STAGE_2, isInitial: false },
    ],
    projectTransitions: [{ id: TR_1, fromStageId: STAGE_1, toStageId: STAGE_2 }],
    projectActionIds: new Set(['proj-act-1']),
    folderActionIdsByKind: new Map([[KIND_1, new Set(['fld-act-1'])]]),
    taskTypes: new Map([
      [
        TYPE_1,
        {
          id: TYPE_1,
          allowedInProjectType: true,
          folderKindId: KIND_1,
          stageIds: new Set([T_STAGE]),
          transitionIds: new Set([T_TR]),
          actionIds: new Set([T_ACT]),
        },
      ],
    ]),
    activeFieldIds: new Set([FIELD_1]),
  };
  return {
    facts,
    treeById: new Map([[treeNode.id, treeNode]]),
    areaById: new Map([[area.id, area]]),
    cardById: new Map([[card.id, card]]),
    projectStageIds: new Set([STAGE_1, STAGE_2]),
    projectTransitionIds: new Set([TR_1]),
  };
}

/** Вспомогательный вызов `checkSchemeEdge` для одной связи. */
function runEdge(edge: ProjectSchemeEdge, ctx = makeContext()): ProjectSchemeProblem[] {
  const problems: ProjectSchemeProblem[] = [];
  checkSchemeEdge({ edge, ...ctx, problems });
  return problems;
}

describe('project-scheme-edge-check (#38 п.18)', () => {
  it('checkAutoCycles ловит цикл карточек и игнорирует выключенные/кнопочные связи', () => {
    const { facts } = makeContext();
    const cardBase = {
      areaId: null,
      typeId: TYPE_1,
      name: 'К',
      title: { kind: 'literal', value: 'К' },
      assignee: { kind: 'project_role', role: 'manager' },
      position: { x: 0, y: 0 },
    };
    const scheme = projectSchemeDocumentSchema.parse({
      areas: [],
      cards: [
        { ...cardBase, id: 'c1' },
        { ...cardBase, id: 'c2' },
      ],
      edges: [
        {
          id: 'e-btn',
          mode: 'by_button',
          source: { kind: 'project_transition', transitionId: TR_1 },
          target: { kind: 'card', cardId: 'c1' },
        },
        {
          id: 'e-off',
          mode: 'auto',
          enabled: false,
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c2' },
        },
        {
          id: 'e-1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c2' },
        },
        {
          id: 'e-2',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c2', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c1' },
        },
        {
          id: 'e-st',
          mode: 'auto',
          source: { kind: 'project_stage', stageId: STAGE_2 },
          target: { kind: 'project_transition', transitionId: TR_1 },
        },
      ],
      milestones: [
        { transitionId: TR_1, autoApply: true },
        { transitionId: 'missing-tr', autoApply: true },
      ],
    });
    const problems: ProjectSchemeProblem[] = [];
    checkAutoCycles(scheme, facts, problems);
    expect(problems.map((p) => p.code)).toContain('auto_edge_cycle');
  });

  it('checkSchemeEdge ловит отсутствующую цель и ошибки источников project_* и folder_action', () => {
    const cases: [ProjectSchemeEdge, string[]][] = [
      [
        {
          id: 'e1',
          mode: 'auto',
          enabled: true,
          source: { kind: 'project_stage', stageId: 'bad' },
          target: { kind: 'card', cardId: 'bad' },
        },
        ['missing_card', 'missing_source_stage'],
      ],
      [
        {
          id: 'e2',
          mode: 'by_button',
          enabled: true,
          source: { kind: 'project_stage', stageId: STAGE_1 },
          target: { kind: 'project_transition', transitionId: 'bad' },
        },
        ['missing_transition', 'invalid_edge_mode', 'invalid_edge_mode'],
      ],
      [
        {
          id: 'e3',
          mode: 'auto',
          enabled: true,
          source: { kind: 'project_transition', transitionId: 'bad' },
          target: { kind: 'card', cardId: 'c1' },
        },
        ['missing_source_button', 'invalid_edge_mode'],
      ],
      [
        {
          id: 'e4',
          mode: 'auto',
          enabled: true,
          source: { kind: 'project_action', actionId: 'bad' },
          target: { kind: 'card', cardId: 'c1' },
        },
        ['missing_source_button', 'invalid_edge_mode'],
      ],
      [
        {
          id: 'e5',
          mode: 'auto',
          enabled: true,
          source: { kind: 'folder_action', areaId: 'bad', actionId: 'fld-act-1' },
          target: { kind: 'card', cardId: 'c1' },
        },
        ['missing_area', 'invalid_edge_mode'],
      ],
      [
        {
          id: 'e6',
          mode: 'by_button',
          enabled: true,
          source: { kind: 'folder_action', areaId: 'area-1', actionId: 'bad' },
          target: { kind: 'card', cardId: 'c1' },
        },
        ['missing_source_button'],
      ],
    ];
    for (const [edge, expected] of cases) {
      expect(runEdge(edge).map((p) => p.code)).toEqual(expected);
    }
  });

  it('checkSchemeEdge проверяет триггеры карточки, режимы и поля условий', () => {
    const target = { kind: 'card' as const, cardId: 'c1' };
    const cases: [ProjectSchemeEdge, string[]][] = [
      [
        {
          id: 'c0',
          mode: 'auto',
          enabled: true,
          source: { kind: 'card', cardId: 'none', trigger: 'completed' },
          target,
        },
        ['missing_card'],
      ],
      [
        {
          id: 'c1',
          mode: 'by_button',
          enabled: true,
          source: { kind: 'card', cardId: 'c1', trigger: 'stage_at_least', stageId: FIELD_BAD },
          target,
        },
        ['missing_source_stage', 'invalid_edge_mode'],
      ],
      [
        {
          id: 'c2',
          mode: 'auto',
          enabled: true,
          source: { kind: 'card', cardId: 'c1', trigger: 'button', transitionId: FIELD_BAD },
          target,
        },
        ['missing_source_button', 'invalid_edge_mode'],
      ],
      [
        {
          id: 'c3',
          mode: 'auto',
          enabled: true,
          source: { kind: 'card', cardId: 'c1', trigger: 'action', actionId: FIELD_BAD },
          target,
        },
        ['missing_source_button', 'invalid_edge_mode'],
      ],
      [
        {
          id: 'c4',
          mode: 'by_button',
          enabled: true,
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target,
        },
        ['invalid_edge_mode'],
      ],
      [
        {
          id: 'c5',
          mode: 'by_button',
          enabled: true,
          source: {
            kind: 'card',
            cardId: 'c1',
            trigger: 'field_changed',
            fieldKey: `cf.${FIELD_BAD}`,
            condition: { kind: 'field_equals', field: `cf.${FIELD_BAD}`, value: 'x' } as never,
          },
          target,
        },
        ['missing_field', 'invalid_edge_mode', 'missing_field'],
      ],
    ];
    for (const [edge, expected] of cases) {
      expect(runEdge(edge).map((p) => p.code)).toEqual(expected);
    }
  });
});
