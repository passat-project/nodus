import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type CustomFieldDefinition, type WorkflowDocument } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import { checkDocumentForPublish } from '../workflow/editor/publish-checks.js';
import { checkWorkflowFormulas } from '../workflow/editor/workflow-formula-checks.js';
import {
  BRANCH_PART,
  CF_EMP_ONLY,
  CF_HOURS,
  STAGE_CLOSED,
  STAGE_DONE,
  STAGE_OPEN,
  TYPE_ID,
  WORK_RATE_LT_1,
} from './resolve-creation.test-helper.js';

/**
 * Тесты Подпакета 2B (#1808): валидация формул веток старта, фоновых правил
 * и скрытого названия при публикации маршрута (`checkWorkflowFormulas` / `checkDocumentForPublish`).
 */

const ISO = '2026-01-01T00:00:00.000Z';

describe('checkWorkflowFormulas и публикация веток старта (#1808 Р2, Р5)', () => {
  /** Создаёт тестовое определение кастомного поля для публикации маршрута. */
  const defOf = (
    id: string,
    number: number,
    type: CustomFieldDefinition['type'],
    name: string,
    employeeCard = false,
    processTypeIds: string[] = [TYPE_ID],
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
      processTypeIds,
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard,
    },
    sortOrder: 0,
    createdAt: ISO,
    updatedAt: ISO,
  });

  const DEFS = [
    defOf(CF_HOURS, 10, 'number', 'Трудозатраты', false, [TYPE_ID]),
    defOf(CF_EMP_ONLY, 11, 'text', 'Табельный номер', true, []),
  ];

  /** Собирает валидный базовый документ маршрута со стадиями open/done/closed. */
  const baseDoc = (): WorkflowDocument => ({
    stages: [
      {
        id: STAGE_OPEN,
        code: null,
        name: 'На разрешении',
        color: 'info',
        systemState: 'backlog',
        outcome: null,
        isInitial: true,
        sortOrder: 0,
        resultIssued: false,
      },
      {
        id: STAGE_DONE,
        code: null,
        name: 'На подтверждении',
        color: 'warning',
        systemState: 'done',
        outcome: null,
        isInitial: false,
        sortOrder: 1,
        resultIssued: false,
      },
      {
        id: STAGE_CLOSED,
        code: null,
        name: 'Одобрена',
        color: 'success',
        systemState: 'closed',
        outcome: 'success',
        isInitial: false,
        sortOrder: 2,
        resultIssued: false,
      },
    ],
    transitions: [
      {
        id: 't1',
        code: null,
        name: 'Подтвердить',
        fromStageId: STAGE_OPEN,
        toStageId: STAGE_DONE,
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
      {
        id: 't2',
        code: null,
        name: 'Закрыть',
        fromStageId: STAGE_DONE,
        toStageId: STAGE_CLOSED,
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
  });

  it('небулево условие ветки старта → error с branchId; employeeCard на current_user → ok', () => {
    const okDoc = baseDoc();
    okDoc.startBranches = [
      {
        id: BRANCH_PART,
        name: 'По табельному',
        toStageId: STAGE_DONE,
        condition: {
          kind: 'op',
          op: 'eq',
          args: [
            { kind: 'field', source: { kind: 'current_user' }, number: 11 },
            { kind: 'literal', value: 'A-1' },
          ],
        },
        formMode: 'shared',
      },
    ];
    expect(checkWorkflowFormulas(okDoc, { category: 'task', definitions: DEFS })).toEqual([]);

    const badDoc = baseDoc();
    badDoc.startBranches = [
      {
        id: BRANCH_PART,
        name: 'Битая ветка',
        toStageId: STAGE_DONE,
        condition: { kind: 'literal', value: 123 },
        formMode: 'shared',
      },
    ];
    const [problem] = checkWorkflowFormulas(badDoc, { category: 'task', definitions: DEFS });
    expect(problem).toMatchObject({
      code: 'formula_invalid',
      severity: 'error',
      branchId: BRANCH_PART,
    });
  });

  it('employeeOnly на self → error; titleFormula с несовместимым типом → warning; current_user в rule → 422 на публикации', async () => {
    const empOnSelf = baseDoc();
    empOnSelf.creation = {
      fields: [
        {
          key: 'description',
          label: null,
          required: false,
          preset: null,
          formula: { kind: 'field', source: { kind: 'self' }, number: 11 },
        },
      ],
      chips: [],
    };
    const selfProblems = checkWorkflowFormulas(empOnSelf, { category: 'task', definitions: DEFS });
    expect(selfProblems).toHaveLength(1);
    expect(selfProblems[0]).toMatchObject({
      code: 'formula_invalid',
      severity: 'error',
      creationField: 'description',
    });

    // В `titleFormula` неверный тип аргумента `add` (строка + число) → warning (обратная совместимость).
    const titleWarn = baseDoc();
    titleWarn.creation = {
      fields: [],
      chips: [],
      hideTitle: true,
      titleFormula: {
        kind: 'op',
        op: 'add',
        args: [
          { kind: 'literal', value: 'строка' },
          { kind: 'literal', value: 1 },
        ],
      },
    };
    const [warn] = checkWorkflowFormulas(titleWarn, { category: 'task', definitions: DEFS });
    expect(warn).toMatchObject({
      code: 'formula_invalid',
      severity: 'warning',
      creationField: 'title',
    });

    // В фоновом правиле `doc.rules` источник `current_user` блокирует публикацию (422 WORKFLOW_INVALID).
    const ruleDoc = baseDoc();
    ruleDoc.rules = [
      {
        id: 'rule-1',
        name: 'Фоновое правило',
        enabled: true,
        ownerId: null,
        onAutomation: false,
        event: { kind: 'record_created' },
        conditions: [{ kind: 'formula', formula: WORK_RATE_LT_1 }],
        steps: [
          {
            id: 'step-1',
            kind: 'notify',
            condition: null,
            recipients: [{ kind: 'record', role: 'creator' }],
            text: { kind: 'text', text: 'Тест' },
          },
        ],
      },
    ];
    const deps = {
      registry: { definitions: vi.fn(async () => DEFS) } as unknown as CustomFieldRegistry,
      profiles: { filterActiveUserIds: vi.fn(async () => []) } as unknown as UserProfileReader,
      types: { list: vi.fn(async () => []), workflowIdOf: vi.fn(async () => null) } as never,
      workflows: { findStages: vi.fn(async () => []) } as never,
      nodeKinds: { nodeKinds: vi.fn(async () => []) } as never,
      templates: { findById: vi.fn(async () => null) } as never,
    };
    await expect(
      checkDocumentForPublish(deps, {
        document: ruleDoc,
        category: 'task',
        tx: {} as TransactionClient,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_INVALID });
  });
});
