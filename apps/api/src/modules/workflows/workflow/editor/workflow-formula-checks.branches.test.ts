import { describe, expect, it } from 'vitest';
import {
  ui,
  type CustomFieldDefinition,
  type CustomFieldType,
  type FormulaNode,
  type WorkflowDraftDocument,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import { liveLayout, resolveLayout } from './layout.js';
import { resolveBranchesAndLayout } from './publish.helpers.js';
import { checkWorkflowFormulas, hasSlotFormulas } from './workflow-formula-checks.js';

/** Юнит-тесты веток старта маршрута (`workflow-formula-checks.ts`, `layout.ts`, `publish.helpers.ts`). */

const CF_TEXT = '50000000-0000-4000-8000-000000000001';
const CF_NUM = '50000000-0000-4000-8000-000000000002';
const S1 = '10000000-0000-4000-8000-000000000001';
const S2 = '10000000-0000-4000-8000-000000000002';
const T1 = '20000000-0000-4000-8000-000000000001';
const B1 = '30000000-0000-4000-8000-000000000001';
const B2 = '30000000-0000-4000-8000-000000000002';
const ISO = '2026-01-01T00:00:00.000Z';

/** Создаёт тестовое определение атрибута для проверок формул маршрута. */
const makeDef = (
  id: string,
  number: number,
  type: CustomFieldType,
  name: string,
): CustomFieldDefinition => ({
  id,
  number,
  type,
  name,
  hint: null,
  settings: {},
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    resourceTypeIds: [],
    employeeCard: false,
  },
  sortOrder: 0,
  createdAt: ISO,
  updatedAt: ISO,
});

const DEFINITIONS = [
  makeDef(CF_TEXT, 1, 'text', 'Шифр'),
  makeDef(CF_NUM, 2, 'number', 'Коэффициент'),
];
const BOOL_COND: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};
const BAD_TITLE_FORMULA: FormulaNode = {
  kind: 'op',
  op: 'add',
  args: [
    { kind: 'literal', value: 'не число' },
    { kind: 'literal', value: 1 },
  ],
};
const TEXT_LITERAL: FormulaNode = { kind: 'literal', value: 'Префилл' };

/** Собирает минимальный черновик маршрута с переданными ветками старта и формой создания. */
function makeDraft(over: Partial<WorkflowDraftDocument> = {}): WorkflowDraftDocument {
  const stage = (
    id: string,
    name: string,
    systemState: 'backlog' | 'active',
    isInitial: boolean,
    sortOrder: number,
  ) => ({
    id,
    code: null,
    name,
    color: 'neutral' as const,
    systemState,
    outcome: null,
    isInitial,
    sortOrder,
    resultIssued: false,
  });
  return {
    stages: [stage(S1, 'Ожидает', 'backlog', true, 0), stage(S2, 'В работе', 'active', false, 1)],
    transitions: [
      {
        id: T1,
        code: null,
        name: 'Взять',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: {
          conditions: [{ kind: 'role_in', roles: ['assignee'] }],
          validators: [],
          steps: [],
        },
        form: { enabled: false, sections: [] },
      },
    ],
    ...over,
  };
}

describe('workflow-formula-checks: ветки старта и titleFormula', () => {
  it('hasSlotFormulas учитывает startBranches и creation.titleFormula', () => {
    expect(hasSlotFormulas(makeDraft())).toBe(false);
    expect(
      hasSlotFormulas(
        makeDraft({
          startBranches: [
            { id: B1, name: 'Ветка', toStageId: S2, condition: BOOL_COND, formMode: 'shared' },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      hasSlotFormulas(
        makeDraft({ creation: { fields: [], chips: [], titleFormula: TEXT_LITERAL } }),
      ),
    ).toBe(true);
  });

  it('валидные булевы условия веток старта (с current_user) и custom-формы проходят без ошибок', () => {
    const doc = makeDraft({
      creation: { fields: [], chips: [], titleFormula: TEXT_LITERAL },
      startBranches: [
        {
          id: B1,
          name: 'Сокращённый день',
          toStageId: S2,
          condition: BOOL_COND,
          formMode: 'custom',
          form: {
            fields: [
              {
                key: `cf.${CF_TEXT}`,
                label: null,
                required: false,
                preset: null,
                formula: TEXT_LITERAL,
              },
            ],
            chips: [],
            titleFormula: TEXT_LITERAL,
          },
        },
      ],
    });
    expect(checkWorkflowFormulas(doc, { category: 'task', definitions: DEFINITIONS })).toEqual([]);
  });

  it('запрещает небулево условие ветки и проверяет ошибки префилла custom-формы и titleFormula', () => {
    const doc = makeDraft({
      creation: { fields: [], chips: [], titleFormula: BAD_TITLE_FORMULA },
      startBranches: [
        {
          id: B1,
          name: '',
          toStageId: S2,
          condition: TEXT_LITERAL,
          formMode: 'custom',
          form: {
            fields: [
              {
                key: `cf.${CF_NUM}`,
                label: null,
                required: false,
                preset: null,
                formula: TEXT_LITERAL,
              },
            ],
            chips: [],
            titleFormula: BAD_TITLE_FORMULA,
          },
        },
        {
          id: B2,
          name: 'Общая форма',
          toStageId: S2,
          condition: { kind: 'field', source: { kind: 'current_user' }, number: 1 },
          formMode: 'shared',
          form: {
            fields: [
              {
                key: `cf.${CF_NUM}`,
                label: null,
                required: false,
                preset: null,
                formula: TEXT_LITERAL,
              },
            ],
            chips: [],
          },
        },
      ],
    });

    const problems = checkWorkflowFormulas(doc, { category: 'task', definitions: DEFINITIONS });
    expect(problems).toHaveLength(5);
    expect(problems[0]).toMatchObject({
      code: 'formula_invalid',
      severity: 'warning',
      creationField: 'title',
    });
    expect(problems[1]).toMatchObject({ code: 'formula_invalid', severity: 'error', branchId: B1 });
    expect(problems[1]?.detail).toContain(ui.automation.panel.kindStartBranch);
    expect(problems[2]).toMatchObject({
      code: 'formula_invalid',
      severity: 'error',
      branchId: B1,
      creationField: `cf.${CF_NUM}`,
    });
    expect(problems[3]).toMatchObject({
      code: 'formula_invalid',
      severity: 'warning',
      branchId: B1,
      creationField: 'title',
    });
    // На B2 ошибка источника у поля current_user (не employeeCard), а слоты shared-формы игнорируются.
    expect(problems[4]).toMatchObject({ code: 'formula_invalid', severity: 'error', branchId: B2 });
  });

  it('неизвестный атрибут в склейке даёт ошибку типа, а одиночный unknown в условии не падает', () => {
    const unknownField: FormulaNode = { kind: 'field', source: { kind: 'self' }, number: 999 };
    const concatUnknown: FormulaNode = {
      kind: 'op',
      op: 'concat',
      args: [unknownField, TEXT_LITERAL],
    };
    const doc = makeDraft({
      startBranches: [
        {
          id: B1,
          name: 'Скрытый атрибут',
          toStageId: S2,
          condition: unknownField,
          formMode: 'custom',
          form: {
            fields: [
              {
                key: `cf.${CF_NUM}`,
                label: null,
                required: false,
                preset: null,
                formula: concatUnknown,
              },
            ],
            chips: [],
          },
        },
      ],
    });
    expect(checkWorkflowFormulas(doc, { category: 'task', definitions: DEFINITIONS })).toEqual([
      expect.objectContaining({
        code: 'formula_invalid',
        branchId: B1,
        creationField: `cf.${CF_NUM}`,
      }),
    ]);
  });
});

describe('layout и publish.helpers: раскладка start и startBranches', () => {
  it('resolveLayout и liveLayout резолвят new:* ветки старта и сохраняют start', () => {
    const resolved = resolveLayout(
      {
        stages: { [S1]: { x: 10, y: 20 } },
        transitions: {},
        start: { x: 5, y: 15 },
        startBranches: { 'new:b1': { labelT: 0.3 }, [B2]: { labelT: 0.8 } },
      },
      { stages: new Map(), transitions: new Map(), startBranches: new Map([['new:b1', B1]]) },
      { stageIds: new Set([S1]), transitionIds: new Set(), branchIds: new Set([B1]) },
    );
    expect(resolved).toEqual({
      stages: { [S1]: { x: 10, y: 20 } },
      transitions: {},
      start: { x: 5, y: 15 },
      startBranches: { [B1]: { labelT: 0.3 } },
    });

    expect(
      resolveLayout(
        { stages: {}, transitions: {}, startBranches: { [B1]: { labelT: 0.5 } } },
        { stages: new Map(), transitions: new Map() },
        { stageIds: new Set(), transitionIds: new Set() },
      ),
    ).toEqual({ stages: {}, transitions: {} });

    expect(
      liveLayout(
        {
          stages: {},
          transitions: {},
          start: { x: 1, y: 2 },
          startBranches: { [B1]: {}, [B2]: {} },
        },
        { stageIds: new Set(), transitionIds: new Set(), branchIds: new Set([B1]) },
      ),
    ).toEqual({ stages: {}, transitions: {}, start: { x: 1, y: 2 }, startBranches: { [B1]: {} } });
  });

  it('resolveBranchesAndLayout перемаппирует new:* ветки и сливает раскладку старта', () => {
    const doc = makeDraft({
      startBranches: [
        {
          id: 'new:b1',
          name: 'Новая',
          toStageId: 'new:s2',
          condition: BOOL_COND,
          formMode: 'shared',
        },
        { id: B2, name: 'Старая', toStageId: S1, condition: BOOL_COND, formMode: 'shared' },
      ],
      layout: {
        stages: { [S1]: { x: 10, y: 10 } },
        transitions: {},
        start: { x: 1, y: 1 },
        startBranches: { 'new:b1': { labelT: 0.25 }, [B2]: { labelT: 0.6 } },
      },
    });
    const stageMap = new Map([['new:s2', S2]]);
    const res = resolveBranchesAndLayout({
      document: doc,
      savedLayout: {
        stages: {},
        transitions: {},
        start: { x: 50, y: 60 },
        startBranches: { [B2]: { labelT: 0.9 }, '00000000-0000-4000-8000-00000000dead': {} },
      },
      savedStartBranches: [],
      created: {
        stages: stageMap,
        transitions: new Map([[T1, T1]]),
        resolve: (id) => stageMap.get(id) ?? id,
      },
    });

    const newBranchId = res.startBranchIds.get('new:b1')!;
    expect(newBranchId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(res.resolvedBranches?.[0]).toMatchObject({ id: newBranchId, toStageId: S2 });
    expect(res.resolvedBranches?.[1]).toMatchObject({ id: B2, toStageId: S1 });
    expect(res.layout.start).toEqual({ x: 50, y: 60 });
    expect(res.layout.startBranches).toEqual({
      [newBranchId]: { labelT: 0.25 },
      [B2]: { labelT: 0.9 },
    });

    const savedBranch: WorkflowStartBranch = {
      id: B1,
      name: 'Сохранённая',
      toStageId: S2,
      condition: BOOL_COND,
      formMode: 'shared',
    };
    const withoutDocBranches = resolveBranchesAndLayout({
      document: makeDraft({ layout: { stages: {}, transitions: {}, start: { x: 2, y: 3 } } }),
      savedLayout: { stages: {}, transitions: {}, startBranches: { [B1]: { labelT: 0.7 } } },
      savedStartBranches: [savedBranch],
      created: { stages: new Map(), transitions: new Map(), resolve: (id) => id },
    });
    expect(withoutDocBranches.resolvedBranches).toBeUndefined();
    expect(withoutDocBranches.layout.start).toEqual({ x: 2, y: 3 });
    expect(withoutDocBranches.layout.startBranches).toEqual({ [B1]: { labelT: 0.7 } });
  });
});
