import { describe, expect, it } from 'vitest';

import { checkProjectScheme, type ProjectSchemeValidationFacts } from './project-scheme-check.js';
import {
  projectSchemeDocumentSchema,
  type ProjectSchemeDocument,
} from './project-scheme.schemas.js';
import { previewStartWorksBodySchema } from './project-scheme-api.schemas.js';
import { projectCompositionInputSchema } from './folder-tree.schemas.js';

const KIND_1 = '11111111-1111-4111-8111-111111111101';
const TYPE_1 = '22222222-2222-4222-8222-222222222201';
const TYPE_2 = '22222222-2222-4222-8222-222222222202';
const STAGE_P1 = '33333333-3333-4333-8333-333333333301';
const STAGE_P2 = '33333333-3333-4333-8333-333333333302';
const STAGE_P3 = '33333333-3333-4333-8333-333333333303';
const TRANS_P1 = '44444444-4444-4444-8444-444444444401';
const T_STAGE_1 = '55555555-5555-4555-8555-555555555501';
const T_ACT_1 = '66666666-6666-4666-8666-666666666601';
const ROLE_FIELD = '77777777-7777-4777-8777-777777777701';
const ATTR_FIELD = '88888888-8888-4888-8888-888888888801';

/** Собирает базовые факты среды для проверки схемы. */
function makeFacts(): ProjectSchemeValidationFacts {
  return {
    folderTree: [
      {
        id: 'area-1',
        parentId: null,
        kindId: KIND_1,
        name: 'Папка 1',
        mode: 'always',
        presetFields: {},
        sortOrder: 0,
      },
    ],
    roles: [
      {
        id: 'role-1',
        fieldId: ROLE_FIELD,
        name: 'Ответственный',
        source: { kind: 'none' },
        showInForm: true,
      },
    ],
    projectStages: [
      { id: STAGE_P1, isInitial: true },
      { id: STAGE_P2, isInitial: false },
    ],
    projectTransitions: [{ id: TRANS_P1, fromStageId: STAGE_P1, toStageId: STAGE_P2 }],
    taskTypes: new Map([
      [
        TYPE_1,
        {
          id: TYPE_1,
          allowedInProjectType: true,
          folderKindId: KIND_1,
          stageIds: new Set([T_STAGE_1]),
          transitionIds: new Set(),
          actionIds: new Set([T_ACT_1]),
        },
      ],
      [
        TYPE_2,
        {
          id: TYPE_2,
          allowedInProjectType: false,
          folderKindId: null,
          stageIds: new Set(),
          transitionIds: new Set(),
          actionIds: new Set(),
        },
      ],
    ]),
    activeFieldIds: new Set([ROLE_FIELD, ATTR_FIELD]),
  };
}

/** Собирает валидную схему из двух карточек, связи «сама», связи «по кнопке» и вехи. */
function validScheme(): ProjectSchemeDocument {
  return projectSchemeDocumentSchema.parse({
    areas: [
      {
        id: 'area-1',
        treeNodeId: 'area-1',
        condition: null,
        collapsed: false,
        position: { x: 0, y: 0 },
      },
    ],
    cards: [
      {
        id: 'card-1',
        areaId: 'area-1',
        typeId: TYPE_1,
        name: 'Работа 1',
        title: { kind: 'literal', value: 'Работа 1' },
        assignee: { kind: 'project_type_role', fieldId: ROLE_FIELD },
        position: { x: 20, y: 40 },
      },
      {
        id: 'card-2',
        areaId: 'area-1',
        typeId: TYPE_1,
        name: 'Работа 2',
        title: { kind: 'literal', value: 'Работа 2' },
        assignee: { kind: 'ask' },
        position: { x: 260, y: 40 },
      },
    ],
    edges: [
      {
        id: 'edge-btn',
        mode: 'by_button',
        source: { kind: 'card', cardId: 'card-1', trigger: 'action', actionId: T_ACT_1 },
        target: { kind: 'card', cardId: 'card-2' },
      },
      {
        id: 'edge-milestone',
        mode: 'auto',
        source: { kind: 'card', cardId: 'card-1', trigger: 'stage_reached', stageId: T_STAGE_1 },
        target: { kind: 'project_transition', transitionId: TRANS_P1 },
      },
    ],
    milestones: [{ transitionId: TRANS_P1, autoApply: true }],
  });
}

describe('checkProjectScheme', () => {
  it('пропускает полностью валидную схему без ошибок', () => {
    expect(checkProjectScheme(validScheme(), makeFacts())).toEqual([]);
  });

  it('обнаруживает недостижимый статус, неразрешённый тип, удалённую роль, цикл «сама» и ask от «сама»', () => {
    const facts = makeFacts();
    facts.projectStages = [...facts.projectStages, { id: STAGE_P3, isInitial: false }];

    const broken = projectSchemeDocumentSchema.parse({
      areas: [{ id: 'area-1', treeNodeId: 'area-1', position: { x: 0, y: 0 } }],
      cards: [
        {
          id: 'c1',
          areaId: 'area-1',
          typeId: TYPE_2,
          name: 'Запрещённый тип',
          title: { kind: 'literal', value: 'A' },
          assignee: { kind: 'project_type_role', fieldId: '99999999-9999-4999-8999-999999999999' },
          position: { x: 0, y: 0 },
        },
        {
          id: 'c2',
          areaId: 'area-1',
          typeId: TYPE_1,
          name: 'Ручной от авто',
          title: { kind: 'literal', value: 'B' },
          assignee: { kind: 'ask' },
          position: { x: 200, y: 0 },
        },
      ],
      edges: [
        {
          id: 'e1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c2' },
        },
        {
          id: 'e2',
          mode: 'auto',
          source: {
            kind: 'card',
            cardId: 'c2',
            trigger: 'stage_reached',
            stageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          },
          target: { kind: 'card', cardId: 'c1' },
        },
      ],
      milestones: [],
    });

    const problems = checkProjectScheme(broken, facts);
    const codes = new Set(problems.map((p) => p.code));
    expect(codes.has('unreachable_project_stage')).toBe(true);
    expect(codes.has('task_type_not_allowed')).toBe(true);
    expect(codes.has('missing_role')).toBe(true);
    expect(codes.has('missing_source_stage')).toBe(true);
    expect(codes.has('auto_edge_cycle')).toBe(true);
    expect(codes.has('ask_assignee_only_auto')).toBe(true);
  });

  it('ловит неверный режим вехи/completed, пустой fieldKey, удалённое поле в title/condition и defaultAreaIds', () => {
    const DELETED_FIELD = '99999999-9999-4999-8999-999999999998';
    const doc = projectSchemeDocumentSchema.parse({
      areas: [{ id: 'area-1', treeNodeId: 'area-1', position: { x: 0, y: 0 } }],
      cards: [
        {
          id: 'c1',
          areaId: 'area-1',
          typeId: TYPE_1,
          name: 'Карточка с битыми ссылками',
          title: { kind: 'literal', value: 'Работа' },
          fields: [{ field: `cf.${DELETED_FIELD}`, value: { kind: 'value', value: 'x' } }],
          quantity: {
            kind: 'per_pick',
            source: 'scheme_areas',
            areaIds: ['area-1'],
            defaultAreaIds: ['missing-area'],
          },
          assignee: { kind: 'project_type_role', fieldId: ROLE_FIELD },
          position: { x: 0, y: 0 },
        },
      ],
      edges: [
        {
          id: 'e-completed-btn',
          mode: 'by_button',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TRANS_P1 },
        },
        {
          id: 'e-field-empty',
          mode: 'auto',
          source: {
            kind: 'card',
            cardId: 'c1',
            trigger: 'field_changed',
            condition: {
              kind: 'records',
              query: {
                subject: { kind: 'self' },
                quantifier: 'all',
                where: [{ kind: 'field', field: `cf.${DELETED_FIELD}`, op: 'filled' }],
              },
            },
          },
          target: { kind: 'card', cardId: 'c1' },
        },
      ],
      milestones: [],
    });

    const problems = checkProjectScheme(doc, makeFacts());
    expect(problems.some((p) => p.elementId === 'c1' && p.code === 'missing_field')).toBe(true);
    expect(problems.some((p) => p.elementId === 'c1' && p.code === 'missing_area')).toBe(true);
    expect(
      problems.some((p) => p.elementId === 'e-completed-btn' && p.code === 'invalid_edge_mode'),
    ).toBe(true);
    expect(
      problems.some((p) => p.elementId === 'e-field-empty' && p.code === 'missing_field'),
    ).toBe(true);
  });

  it('отвергает дубликаты id в схеме, дубли tempId и невалидные customFields в превью', () => {
    expect(
      projectSchemeDocumentSchema.safeParse({
        areas: [
          { id: 'dup', treeNodeId: 'area-1', position: { x: 0, y: 0 } },
          { id: 'dup', treeNodeId: 'area-1', position: { x: 10, y: 0 } },
        ],
      }).success,
    ).toBe(false);

    expect(
      projectCompositionInputSchema.safeParse({
        folders: [
          { tempId: 'f1', treeNodeId: 'n1', kindId: KIND_1, name: 'А' },
          { tempId: 'f1', treeNodeId: 'n1', kindId: KIND_1, name: 'Б' },
        ],
      }).success,
    ).toBe(false);

    expect(
      projectCompositionInputSchema.safeParse({
        folders: [
          {
            tempId: 'f1',
            parentNodeId: KIND_1,
            parentTempId: 'f0',
            treeNodeId: 'n1',
            kindId: KIND_1,
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      previewStartWorksBodySchema.safeParse({
        typeId: TYPE_1,
        customFields: { __proto__: 'bad', notAUuid: 'x' },
        folders: [],
      }).success,
    ).toBe(false);
  });
});
