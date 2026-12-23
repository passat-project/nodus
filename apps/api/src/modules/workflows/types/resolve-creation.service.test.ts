import { describe, expect, it, vi } from 'vitest';
import {
  creationSlots,
  ErrorCode,
  normalizeTypeConfig,
  Permission,
  WORKFLOW_EVENTS,
  type AuthUser,
  type CreationForm,
  type CustomFieldDefinition,
  type FormulaNode,
  type ProcessType,
  type WorkflowDocument,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { CatalogStage, ProcessCatalogReader } from '../ports/process-catalog-reader.port.js';
import { ProcessTypeFormCleanerProvider } from '../ports/process-type-form-cleaner.provider.js';
import { checkDocumentForPublish } from '../workflow/editor/publish-checks.js';
import { checkWorkflowFormulas } from '../workflow/editor/workflow-formula-checks.js';
import { ResolveCreationService } from './resolve-creation.service.js';

/**
 * Тесты Подпакета 2B (#1808): пре-резолв ветки старта и формы (`ResolveCreationService`),
 * валидация формул веток/правил/названия (`checkWorkflowFormulas` / `checkDocumentForPublish`)
 * и вычистка удалённого атрибута из custom-форм веток (`ProcessTypeFormCleanerProvider`).
 */

const TYPE_ID = '11111111-1111-4111-8111-111111111111';
const WF_ID = '22222222-2222-4222-8222-222222222222';
const STAGE_OPEN = '33333333-3333-4333-8333-333333333331';
const STAGE_DONE = '33333333-3333-4333-8333-333333333332';
const STAGE_CLOSED = '33333333-3333-4333-8333-333333333333';
const BRANCH_PART = '44444444-4444-4444-8444-444444444441';
const BRANCH_SECOND = '44444444-4444-4444-8444-444444444442';
const CF_HOURS = '55555555-5555-4555-8555-555555555551';
const CF_EMP_ONLY = '55555555-5555-4555-8555-555555555552';
const USER_ID = '66666666-6666-4666-8666-666666666661';
const SECRET_PROJECT_ID = '77777777-7777-4777-8777-777777777771';
const ISO = '2026-01-01T00:00:00.000Z';

/** Базовая форма типа: описание без пресета и скрытый пресет приоритета. */
const BASE_FORM: CreationForm = {
  fields: [
    { key: 'description', label: null, required: false, preset: null },
    { key: 'priority', label: null, required: false, preset: 'high' },
  ],
  chips: [],
};

/** Собственная форма ветки неполной ставки: обязательные трудозатраты + скрытый пресет. */
const PART_TIME_FORM: CreationForm = {
  fields: [
    { key: `cf.${CF_HOURS}`, label: 'Трудозатраты', required: true, preset: null },
    { key: 'priority', label: null, required: false, preset: 'urgent' },
  ],
  chips: [],
};

/** Условие pre-open: `Текущий пользователь · Ставка < 1`. */
const WORK_RATE_LT_1: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

/** Сборка фикстуры `ProcessType` с заданными ветками старта. */
function makeType(startBranches: WorkflowStartBranch[] = []): ProcessType {
  return {
    id: TYPE_ID,
    code: 'overtime',
    name: 'Переработка',
    category: 'task',
    direction: null,
    icon: 'calendar-clock',
    color: 'warning',
    description: '',
    creatable: true,
    isSystem: false,
    sortOrder: 0,
    archivedAt: null,
    workflowId: WF_ID,
    config: normalizeTypeConfig({}),
    creationForm: BASE_FORM,
    startBranches,
    viewer: { canView: true, canCreate: true },
    numbering: null,
  };
}

/** Фикстура живых стадий маршрута (начальная open + done + closed). */
const STAGES: CatalogStage[] = [
  {
    id: STAGE_OPEN,
    workflowId: WF_ID,
    code: null,
    name: 'На разрешении',
    color: 'info',
    systemState: 'backlog',
    outcome: null,
    isInitial: true,
    sortOrder: 0,
    archivedAt: null,
  },
  {
    id: STAGE_DONE,
    workflowId: WF_ID,
    code: null,
    name: 'На подтверждении',
    color: 'warning',
    systemState: 'done',
    outcome: null,
    isInitial: false,
    sortOrder: 1,
    archivedAt: null,
  },
  {
    id: STAGE_CLOSED,
    workflowId: WF_ID,
    code: null,
    name: 'Одобрена',
    color: 'success',
    systemState: 'closed',
    outcome: 'success',
    isInitial: false,
    sortOrder: 2,
    archivedAt: null,
  },
];

/** Сборка пользователя для HTTP-вызовов. */
function makeUser(permissions: string[] = []): AuthUser {
  return {
    id: USER_ID,
    email: 'olya@passat.by',
    displayName: 'Оля',
    permissions,
  } as unknown as AuthUser;
}

describe('ResolveCreationService (#1808 Р7)', () => {
  const partBranch: WorkflowStartBranch = {
    id: BRANCH_PART,
    name: 'Неполная ставка',
    toStageId: STAGE_DONE,
    condition: WORK_RATE_LT_1,
    formMode: 'custom',
    form: PART_TIME_FORM,
  };

  it('выбирает pre-open ветку, маскирует пресеты без workflow.manage и сохраняет их с правом', async () => {
    const type = makeType([partBranch]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => [{ value: true, error: null }]),
    } as unknown as FormulaCells;
    const service = new ResolveCreationService(catalog, formulas);

    const regular = await service.resolve(makeUser([]), TYPE_ID, {});
    expect(regular.branchId).toBe(BRANCH_PART);
    expect(regular.branchName).toBe('Неполная ставка');
    expect(regular.targetStageId).toBe(STAGE_DONE);
    // Без workflow.manage скрытый пресет `priority` маскируется в пустую строку `''`.
    expect(creationSlots(regular.form).find((f) => f.key === 'priority')?.preset).toBe('');

    const admin = await service.resolve(makeUser([Permission.WORKFLOW_MANAGE]), TYPE_ID, {});
    expect(creationSlots(admin.form).find((f) => f.key === 'priority')?.preset).toBe('urgent');
  });

  it('при несовпадении веток (ставка 1.0 / null) возвращает базовую форму и начальную стадию', async () => {
    const type = makeType([partBranch]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => [{ value: false, error: null }]),
    } as unknown as FormulaCells;
    const service = new ResolveCreationService(catalog, formulas);

    const res = await service.resolve(makeUser([]), TYPE_ID, {});
    expect(res.branchId).toBeNull();
    expect(res.branchName).toBeNull();
    expect(res.targetStageId).toBe(STAGE_OPEN);
    expect(creationSlots(res.form).map((f) => f.key)).toEqual(['description', 'priority']);
    expect(creationSlots(res.form).find((f) => f.key === 'priority')?.preset).toBe('');
  });

  it('fail-closed 404 при чужом/невидимом projectId (даже если веток 0)', async () => {
    const type = makeType([]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => {
        throw DomainException.notFound('Formula host not found');
      }),
    } as unknown as FormulaCells;
    const service = new ResolveCreationService(catalog, formulas);

    await expect(
      service.resolve(makeUser([]), TYPE_ID, { projectId: SECRET_PROJECT_ID }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('при ошибке вычисления первой ветки логирует warn без ПДн и переходит ко второй ветке', async () => {
    const secondBranch: WorkflowStartBranch = {
      id: BRANCH_SECOND,
      name: 'Запасная ветка',
      toStageId: STAGE_CLOSED,
      condition: WORK_RATE_LT_1,
      formMode: 'shared',
    };
    const type = makeType([partBranch, secondBranch]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => [
        { value: null, error: { code: 'eval_failed' as const, message: 'fail' } },
        { value: true, error: null },
      ]),
    } as unknown as FormulaCells;
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const service = new ResolveCreationService(catalog, formulas, logger as never);

    const res = await service.resolve(makeUser([]), TYPE_ID, {});
    expect(res.branchId).toBe(BRANCH_SECOND);
    expect(res.targetStageId).toBe(STAGE_CLOSED);
    expect(logger.warn).toHaveBeenCalledWith(
      { workflowId: WF_ID, branchId: BRANCH_PART, errorCode: 'eval_failed' },
      expect.any(String),
    );
  });

  it('resolveFormForContext возвращает custom-форму совпавшей ветки и не дёргает формулы без custom-веток', async () => {
    const evaluateBatch = vi.fn(async () => [{ value: true, error: null }]);
    const service = new ResolveCreationService(
      {} as ProcessCatalogReader,
      { evaluateBatch } as unknown as FormulaCells,
    );

    const sharedOnly = makeType([{ ...partBranch, formMode: 'shared', form: null }]);
    const fallback = await service.resolveFormForContext(sharedOnly, { trustHost: true });
    expect(fallback).toEqual(BASE_FORM);
    expect(evaluateBatch).not.toHaveBeenCalled();

    const customType = makeType([partBranch]);
    const matched = await service.resolveFormForContext(customType, {
      actor: makeUser([]),
      trustHost: true,
      projectId: SECRET_PROJECT_ID,
    });
    expect(matched).toEqual(PART_TIME_FORM);
    expect(evaluateBatch).toHaveBeenCalledTimes(1);
  });
});

describe('checkWorkflowFormulas и публикация веток старта (#1808 Р2, Р5)', () => {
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

describe('ProcessTypeFormCleanerProvider (#1808 Р5)', () => {
  it('вычищает удалённый атрибут из start_branches[].form.fields и эмитит TYPE_UPDATED', async () => {
    const emit = vi.fn(async () => undefined);
    const cleaner = new ProcessTypeFormCleanerProvider({ emit } as unknown as EventBus);
    const queryRaw = vi
      .fn()
      // 1-й запрос: workflows.creation — ничего не тронул
      .mockResolvedValueOnce([])
      // 2-й запрос: workflows.start_branches — очистил маршрут
      .mockResolvedValueOnce([{ id: WF_ID }])
      // 3-й запрос: затронутые типы
      .mockResolvedValueOnce([{ id: TYPE_ID, name: 'Переработка' }]);
    const tx = { $queryRaw: queryRaw } as unknown as TransactionClient;

    const affected = await cleaner.removeFieldFromCreationForms(CF_HOURS, USER_ID, tx);
    expect(affected).toEqual([{ typeId: TYPE_ID, name: 'Переработка' }]);
    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenCalledWith(
      tx,
      WORKFLOW_EVENTS.TYPE_UPDATED,
      { typeId: TYPE_ID, fields: ['creation'] },
      { actorId: USER_ID, aggregateType: 'process_type', aggregateId: TYPE_ID },
    );
  });
});
