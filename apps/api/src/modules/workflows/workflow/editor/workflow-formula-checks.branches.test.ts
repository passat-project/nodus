import { describe, expect, it } from 'vitest';
import {
  ui,
  type CustomFieldDefinition,
  type CustomFieldType,
  type FormulaNode,
  type WorkflowDraftDocument,
} from '@nodus/contracts';

import { checkWorkflowFormulas, hasSlotFormulas } from './workflow-formula-checks.js';

/** Юнит-тесты проверок формул веток старта маршрута (`workflow-formula-checks.ts`). */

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
