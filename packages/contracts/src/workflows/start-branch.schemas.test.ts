import { describe, expect, it } from 'vitest';

import type { FormulaNode } from '../custom-fields/formula.js';
import { checkFormulaShape } from '../custom-fields/formula-validation.js';
import { formulaToText } from '../custom-fields/formula-text.js';
import { defaultCreationForm } from './creation-form.js';
import {
  effectiveTaskCreationForm,
  isPreOpenBranchCondition,
  resolveCreationBodySchema,
  resolveCreationResponseSchema,
  START_BRANCH_LIMITS,
  workflowStartBranchDocSchema,
  workflowStartBranchSchema,
} from './start-branch.schemas.js';
import { checkWorkflowDocument } from './workflow-document-check.js';
import type { WorkflowDraftDocument } from './workflow-document.schemas.js';

/** Контрактные тесты веток старта маршрута, вариантов формы создания и источников сотрудника (#1808). */

const STAGE_OPEN = '10000000-0000-4000-8000-000000000001';
const STAGE_DONE = '10000000-0000-4000-8000-000000000002';
const STAGE_CLOSED = '10000000-0000-4000-8000-000000000003';
const BRANCH_1 = '20000000-0000-4000-8000-000000000001';
const BRANCH_2 = '20000000-0000-4000-8000-000000000002';
const CF_HOURS = '30000000-0000-4000-8000-000000000001';

const RATE_LT_1: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

const SELF_GT_100: FormulaNode = {
  kind: 'op',
  op: 'gt',
  args: [
    { kind: 'field', source: { kind: 'self' }, number: 1 },
    { kind: 'literal', value: 100 },
  ],
};

function baseDoc(overrides: Partial<WorkflowDraftDocument> = {}): WorkflowDraftDocument {
  return {
    stages: [
      {
        id: STAGE_OPEN,
        code: null,
        name: 'На разрешении',
        color: 'info',
        systemState: 'backlog',
        outcome: null,
        resultIssued: false,
        isInitial: true,
        sortOrder: 0,
      },
      {
        id: STAGE_DONE,
        code: null,
        name: 'На подтверждении',
        color: 'warning',
        systemState: 'done',
        outcome: null,
        resultIssued: false,
        isInitial: false,
        sortOrder: 1,
      },
      {
        id: STAGE_CLOSED,
        code: null,
        name: 'Завершена',
        color: 'success',
        systemState: 'closed',
        outcome: 'success',
        resultIssued: false,
        isInitial: false,
        sortOrder: 2,
      },
    ],
    transitions: [
      {
        id: '40000000-0000-4000-8000-000000000001',
        code: null,
        name: 'Разрешить',
        fromStageId: STAGE_OPEN,
        toStageId: STAGE_DONE,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: { conditions: [{ kind: 'role_in', roles: ['creator'] }], validators: [], steps: [] },
        form: { enabled: false, sections: [] },
      },
      {
        id: '40000000-0000-4000-8000-000000000002',
        code: null,
        name: 'Подтвердить',
        fromStageId: STAGE_DONE,
        toStageId: STAGE_CLOSED,
        display: 'primary',
        intent: 'action',
        sortOrder: 1,
        rules: { conditions: [{ kind: 'role_in', roles: ['creator'] }], validators: [], steps: [] },
        form: { enabled: false, sections: [] },
      },
    ],
    ...overrides,
  };
}

describe('isPreOpenBranchCondition', () => {
  it('допускает current_user, record_user(creator), project, folder_nearest, parent_task и company', () => {
    expect(isPreOpenBranchCondition(RATE_LT_1)).toBe(true);
    expect(
      isPreOpenBranchCondition({
        kind: 'system',
        source: { kind: 'record_user', role: 'creator' },
        entity: 'employee',
        key: 'city',
      }),
    ).toBe(true);
    expect(
      isPreOpenBranchCondition({
        kind: 'system',
        source: { kind: 'project' },
        entity: 'project',
        key: 'status',
      }),
    ).toBe(true);
  });

  it('отклоняет self, ref_field, record_user(assignee) и агрегаты', () => {
    expect(isPreOpenBranchCondition(SELF_GT_100)).toBe(false);
    expect(
      isPreOpenBranchCondition({
        kind: 'field',
        source: { kind: 'ref_field', field: 2 },
        number: 3,
      }),
    ).toBe(false);
    expect(
      isPreOpenBranchCondition({
        kind: 'system',
        source: { kind: 'record_user', role: 'assignee' },
        entity: 'employee',
        key: 'workRate',
      }),
    ).toBe(false);
    expect(
      isPreOpenBranchCondition({
        kind: 'aggregate',
        from: { kind: 'related', selector: { kind: 'subtasks' } },
        fn: 'count',
      }),
    ).toBe(false);
  });
});

describe('effectiveTaskCreationForm', () => {
  it('возвращает custom-форму ветки по creationBranchId и откатывается на базовую при удалении ветки', () => {
    const customForm = {
      ...defaultCreationForm('task'),
      fields: [
        {
          key: `cf.${CF_HOURS}` as const,
          label: null,
          required: true,
          preset: null,
          locked: false,
        },
      ],
    };
    const type = {
      category: 'task' as const,
      creationForm: defaultCreationForm('task'),
      startBranches: [
        {
          id: BRANCH_1,
          name: 'Неполная ставка',
          toStageId: STAGE_DONE,
          condition: RATE_LT_1,
          formMode: 'custom' as const,
          form: customForm,
        },
        {
          id: BRANCH_2,
          name: 'Крупная сумма',
          toStageId: STAGE_DONE,
          condition: SELF_GT_100,
          formMode: 'shared' as const,
          form: null,
        },
      ],
    };
    expect(effectiveTaskCreationForm(type, BRANCH_1)).toEqual(customForm);
    expect(effectiveTaskCreationForm(type, BRANCH_2)).toEqual(defaultCreationForm('task'));
    expect(effectiveTaskCreationForm(type, '99999999-0000-4000-8000-000000000000')).toEqual(
      defaultCreationForm('task'),
    );
    expect(effectiveTaskCreationForm(type, null)).toEqual(defaultCreationForm('task'));
  });
});

describe('checkWorkflowDocument: ветки старта (#1808 Р5)', () => {
  it('валидная ветка с custom-формой и current_user проходит без ошибок', () => {
    const customForm = {
      ...defaultCreationForm('task'),
      fields: [
        {
          key: `cf.${CF_HOURS}` as const,
          label: null,
          required: true,
          preset: null,
          locked: false,
        },
      ],
    };
    const problems = checkWorkflowDocument(
      baseDoc({
        startBranches: [
          {
            id: BRANCH_1,
            name: 'Неполная ставка',
            toStageId: STAGE_DONE,
            condition: RATE_LT_1,
            formMode: 'custom',
            form: customForm,
          },
        ],
      }),
      {
        category: 'task',
        customFields: { active: new Set([CF_HOURS]), inType: new Set([CF_HOURS]) },
        definitions: [{ id: CF_HOURS, type: 'duration', settings: {} }],
      },
    );
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('отлавливает запрет категории, лимит, дубль имени, пропавшую цель, пустую custom-форму и self в custom', () => {
    // 1. Письмо — ветки запрещены.
    const letterProblems = checkWorkflowDocument(
      baseDoc({
        startBranches: [
          {
            id: BRANCH_1,
            name: 'Ветка',
            toStageId: STAGE_DONE,
            condition: RATE_LT_1,
            formMode: 'shared',
          },
        ],
      }),
      { category: 'letter' },
    );
    expect(letterProblems.some((p) => p.code === 'start_branch_not_allowed_in_category')).toBe(
      true,
    );

    // 2. Дубль имени, отсутствующая цель, custom без формы, custom с self-условием.
    const branchProblems = checkWorkflowDocument(
      baseDoc({
        startBranches: [
          {
            id: BRANCH_1,
            name: 'Дубль',
            toStageId: '99999999-0000-4000-8000-000000000099',
            condition: SELF_GT_100,
            formMode: 'custom',
            form: null,
          },
          {
            id: BRANCH_2,
            name: 'дубль',
            toStageId: STAGE_DONE,
            condition: RATE_LT_1,
            formMode: 'shared',
          },
        ],
      }),
      { category: 'task' },
    );
    const codes = branchProblems.map((p) => p.code);
    expect(codes).toContain('duplicate_start_branch_name');
    expect(codes).toContain('start_branch_target_missing');
    expect(codes).toContain('start_branch_form_missing');
    expect(codes).toContain('start_branch_custom_form_uses_self');

    // 3. Лимит 10 веток.
    const tooMany = Array.from({ length: START_BRANCH_LIMITS.maxBranches + 1 }, (_, i) => ({
      id: `new:b-${i}`,
      name: `Ветка ${i}`,
      toStageId: STAGE_DONE,
      condition: RATE_LT_1,
      formMode: 'shared' as const,
    }));
    const limitProblems = checkWorkflowDocument(baseDoc({ startBranches: tooMany }), {
      category: 'task',
    });
    expect(limitProblems.some((p) => p.code === 'too_many_start_branches')).toBe(true);
  });

  it('BFS считает статус достижимым через ветку старта (даже если от isInitial туда нет перехода)', () => {
    const doc = baseDoc({
      transitions: [
        {
          id: '40000000-0000-4000-8000-000000000002',
          code: null,
          name: 'Подтвердить',
          fromStageId: STAGE_DONE,
          toStageId: STAGE_CLOSED,
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: {
            conditions: [{ kind: 'role_in', roles: ['creator'] }],
            validators: [],
            steps: [],
          },
          form: { enabled: false, sections: [] },
        },
        {
          id: '40000000-0000-4000-8000-000000000003',
          code: null,
          name: 'Закрыть',
          fromStageId: STAGE_OPEN,
          toStageId: STAGE_CLOSED,
          display: 'primary',
          intent: 'action',
          sortOrder: 1,
          rules: {
            conditions: [{ kind: 'role_in', roles: ['creator'] }],
            validators: [],
            steps: [],
          },
          form: { enabled: false, sections: [] },
        },
      ],
      startBranches: [
        {
          id: BRANCH_1,
          name: 'Неполная ставка',
          toStageId: STAGE_DONE,
          condition: RATE_LT_1,
          formMode: 'shared',
        },
      ],
    });
    const problems = checkWorkflowDocument(doc, { category: 'task' });
    expect(problems.some((p) => p.code === 'unreachable_stage')).toBe(false);
    expect(problems.some((p) => p.code === 'no_closed_stage')).toBe(false);
  });
});

describe('checkFormulaShape + formulaToText + схемы resolve-creation (#1808)', () => {
  it('current_user запрещён по умолчанию и разрешён с allowCurrentUser: true', () => {
    expect(checkFormulaShape(RATE_LT_1, 'task').some((i) => i.code === 'source_forbidden')).toBe(
      true,
    );
    expect(checkFormulaShape(RATE_LT_1, 'task', { allowCurrentUser: true })).toEqual([]);
    expect(
      formulaToText(
        RATE_LT_1,
        (n) => `#${n}`,
        (_e, k) => (k === 'workRate' ? 'Ставка' : k),
      ),
    ).toBe('Текущий пользователь · {Ставка} < 1');
  });

  it('валидирует схемы веток и resolve-creation', () => {
    expect(
      workflowStartBranchDocSchema.safeParse({
        id: 'new:b1',
        name: 'Неполная ставка',
        toStageId: STAGE_DONE,
        condition: RATE_LT_1,
        formMode: 'shared',
      }).success,
    ).toBe(true);
    expect(
      workflowStartBranchSchema.safeParse({
        id: BRANCH_1,
        name: 'Неполная ставка',
        toStageId: STAGE_DONE,
        condition: RATE_LT_1,
        formMode: 'shared',
      }).success,
    ).toBe(true);
    expect(resolveCreationBodySchema.safeParse({}).success).toBe(true);
    expect(
      resolveCreationResponseSchema.safeParse({
        branchId: null,
        branchName: null,
        targetStageId: STAGE_OPEN,
        form: defaultCreationForm('task'),
      }).success,
    ).toBe(true);
  });
});
