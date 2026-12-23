import { describe, expect, it } from 'vitest';

import type { FormulaNode } from '../custom-fields/formula.js';
import { defaultCreationForm } from './creation-form.js';
import { START_BRANCH_LIMITS } from './start-branch.schemas.js';
import { checkWorkflowDocument } from './workflow-document-check.js';
import type { WorkflowDraftDocument } from './workflow-document.schemas.js';

/** Тесты проверки веток старта в документе маршрута `checkWorkflowDocument` (#1808 Р5). */

/** Идентификаторы этапов, веток и атрибута для фикстур документа маршрута. */
const STAGE_OPEN = '10000000-0000-4000-8000-000000000001';
const STAGE_DONE = '10000000-0000-4000-8000-000000000002';
const STAGE_CLOSED = '10000000-0000-4000-8000-000000000003';
const BRANCH_1 = '20000000-0000-4000-8000-000000000001';
const BRANCH_2 = '20000000-0000-4000-8000-000000000002';
const CF_HOURS = '30000000-0000-4000-8000-000000000001';

/** Условие формулы «ставка текущего пользователя меньше 1». */
const RATE_LT_1: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

/** Условие формулы, зависящее от поля самой заявки (`self`). */
const SELF_GT_100: FormulaNode = {
  kind: 'op',
  op: 'gt',
  args: [
    { kind: 'field', source: { kind: 'self' }, number: 1 },
    { kind: 'literal', value: 100 },
  ],
};

/** Базовый черновик документа маршрута с тремя статусами и двумя переходами. */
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
