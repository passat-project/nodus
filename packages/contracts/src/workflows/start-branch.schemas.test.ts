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
  workflowStartBranchDocSchema,
  workflowStartBranchSchema,
} from './start-branch.schemas.js';

/** Контрактные тесты веток старта маршрута, вариантов формы создания и источников сотрудника (#1808). */

const STAGE_OPEN = '10000000-0000-4000-8000-000000000001';
const STAGE_DONE = '10000000-0000-4000-8000-000000000002';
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
