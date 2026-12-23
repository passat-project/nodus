import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  normalizeTypeConfig,
  TASK_EVENTS,
  type AuthUser,
  type CreationForm,
  type FormulaNode,
  type ProcessType,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ChatMessageAccess } from '../../chat/message-access.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { NumberIssue } from '../../custom-fields/ports/number-issue.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type {
  CatalogStage,
  ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import type { WorkflowEnginePort } from '../../workflows/ports/workflow-engine.port.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import type { TaskDeciders } from '../access/task-deciders.service.js';
import type { TaskProjectRights } from '../access/task-project-rights.js';
import type { ChecklistRepository } from '../checklist/checklist.repository.js';
import type { TaskHoldersService } from '../holders/task-holders.service.js';
import { TaskCreatePolicy } from './task-create.policy.js';
import type { TaskCreationScope } from './task-creation-scope.service.js';
import type { TaskDtoMapper } from './task-dto.mapper.js';
import type { TasksQueryService } from './tasks-query.service.js';
import type { TasksRepository } from './tasks.repository.js';
import { TasksService } from './tasks.service.js';

/**
 * Интеграционные юнит-тесты Подпакета 2C (#1808):
 * двухфазный выбор ветки старта при создании (`TasksService.create`, `TaskStepCreator.create`),
 * старт в `done`/`closed` (`completedAt`, `deciderIds`, пропуск `press`),
 * пиннинг `creationBranchId` на `PATCH` после смены профиля/ставки и при удалённой ветке,
 * сброс `creationBranchId` при смене типа (`TasksRepository.setType`) и обработка ошибок формул.
 */

const TYPE_ID = '11111111-1111-4111-8111-111111111111';
const WF_ID = '22222222-2222-4222-8222-222222222222';
const STAGE_APPROVE = '33333333-3333-4333-8333-333333333331';
const STAGE_CONFIRM = '33333333-3333-4333-8333-333333333332';
const STAGE_CLOSED = '33333333-3333-4333-8333-333333333333';
const STAGE_DIRECTOR = '33333333-3333-4333-8333-333333333334';
const BRANCH_PART_TIME = '44444444-4444-4444-8444-444444444441';
const BRANCH_HIGH_SUM = '44444444-4444-4444-8444-444444444442';
const BRANCH_AUTO_CLOSE = '44444444-4444-4444-8444-444444444443';
const CF_DATE = '55555555-5555-4555-8555-555555555551';
const CF_HOURS = '55555555-5555-4555-8555-555555555552';
const CF_SUM = '55555555-5555-4555-8555-555555555553';
const OLYA_ID = '66666666-6666-4666-8666-666666666661';
const PETYA_ID = '66666666-6666-4666-8666-666666666662';
const MANAGER_ID = '66666666-6666-4666-8666-666666666663';
const FINDIR_ID = '66666666-6666-4666-8666-666666666664';
const TASK_ID = '88888888-8888-4888-8888-888888888881';

/** Основная форма «Переработка» (полная ставка): дата не раньше сегодня, трудозатраты не требуются. */
const FULL_TIME_FORM: CreationForm = {
  fields: [
    {
      key: `cf.${CF_DATE}`,
      label: 'Дата переработки',
      required: true,
      preset: null,
      minDate: 'today',
    },
  ],
  chips: [],
};

/** Форма ветки «Неполная ставка»: любая дата, трудозатраты обязательны. */
const PART_TIME_FORM: CreationForm = {
  fields: [
    { key: `cf.${CF_DATE}`, label: 'Дата переработки', required: true, preset: null },
    { key: `cf.${CF_HOURS}`, label: 'Трудозатраты', required: true, preset: null },
  ],
  chips: [],
};

const WORK_RATE_LT_1: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

const SELF_SUM_GT_10000: FormulaNode = {
  kind: 'op',
  op: 'gt',
  args: [
    { kind: 'field', source: { kind: 'self' }, number: 10 },
    { kind: 'literal', value: 10_000 },
  ],
};

const STAGES: CatalogStage[] = [
  {
    id: STAGE_APPROVE,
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
    id: STAGE_CONFIRM,
    workflowId: WF_ID,
    code: null,
    name: 'На подтверждении',
    color: 'warning',
    systemState: 'done',
    outcome: null,
    isInitial: false,
    sortOrder: 1,
    resultIssued: true,
    archivedAt: null,
  },
  {
    id: STAGE_DIRECTOR,
    workflowId: WF_ID,
    code: null,
    name: 'Директору',
    color: 'info',
    systemState: 'active',
    outcome: null,
    isInitial: false,
    sortOrder: 2,
    archivedAt: null,
  },
  {
    id: STAGE_CLOSED,
    workflowId: WF_ID,
    code: null,
    name: 'Закрыта сразу',
    color: 'success',
    systemState: 'closed',
    outcome: 'success',
    isInitial: false,
    sortOrder: 3,
    archivedAt: null,
  },
];

function makeType(startBranches: WorkflowStartBranch[]): ProcessType {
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
    creationForm: FULL_TIME_FORM,
    startBranches,
    viewer: { canView: true, canCreate: true },
    numbering: null,
  };
}

function makeUser(id: string): AuthUser {
  return { id, email: `${id}@passat.by`, displayName: id, permissions: [] } as unknown as AuthUser;
}

/** Собирает окружение `TasksService` с перехватом `repo.create`, `press`, `deciders` и `eventBus`. */
function setupCreateHarness(opts: {
  type: ProcessType;
  evaluateBatch: NonNullable<FormulaCells['evaluateBatch']>;
}) {
  const createdRecords: Array<Record<string, unknown>> = [];
  const emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const repo = {
    stageKeyAt: vi.fn(async () => '0|hzzzzz:'),
    create: vi.fn(async (data: Record<string, unknown>) => {
      createdRecords.push(data);
      return {
        id: TASK_ID,
        number: 101,
        title: data.title,
        description: data.description,
        typeId: data.typeId,
        workflowId: data.workflowId,
        stageId: data.stageId,
        systemState: data.systemState,
        creatorId: data.creatorId,
        assigneeId: data.assigneeId,
        projectId: data.projectId ?? null,
        parentId: data.parentId ?? null,
        nodeId: data.nodeId ?? null,
        source: data.source,
        sourceId: data.sourceId ?? null,
        confidential: Boolean(data.confidential),
        customFields: data.customFields ?? {},
        creationBranchId: data.creationBranchId ?? null,
        completedAt: data.completedAt ?? null,
        resultIssuedAt: data.resultIssuedAt ?? null,
        deadline: data.deadline ?? null,
        createdAt: new Date('2026-12-23T10:00:00.000Z'),
      };
    }),
    updateFields: vi.fn(async () => undefined),
    findListRow: vi.fn(async () => ({ id: TASK_ID })),
  } as unknown as TasksRepository;
  const eventBus = {
    emit: vi.fn(async (_tx: unknown, event: string, payload: Record<string, unknown>) => {
      emitted.push({ event, payload });
    }),
  } as unknown as EventBus;
  const press = { ensureForStage: vi.fn(async () => undefined) } as unknown as WorkflowPress;
  const deciders = {
    idsForStage: vi.fn(async (_tx: unknown, _task: unknown, stage: { id: string }) =>
      stage.id === STAGE_CONFIRM ? [MANAGER_ID] : [FINDIR_ID],
    ),
  } as unknown as TaskDeciders;
  const holders = {
    recompute: vi.fn(async () => ({ added: [], removed: [] })),
  } as unknown as TaskHoldersService;
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  } as unknown as UserProfileReader;
  const policy = new TaskCreatePolicy(profiles);
  const formulas = {
    evaluateBatch: vi.fn(opts.evaluateBatch),
    stateFor: vi.fn(async () => new Map()),
  } as unknown as FormulaCells;
  const catalog = {
    resolveType: vi.fn(async () => opts.type),
    liveStages: vi.fn(async () => STAGES),
    typeById: vi.fn(async () => opts.type),
  } as unknown as ProcessCatalogReader;
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const service = new TasksService(
    {
      run: async <T>(fn: (tx: TransactionClient) => Promise<T>) => fn({} as TransactionClient),
    } as never,
    eventBus,
    repo,
    { createInitial: vi.fn(async () => undefined) } as unknown as ChecklistRepository,
    catalog,
    { execute: vi.fn() } as unknown as WorkflowEnginePort,
    {} as TasksQueryService,
    { toListItems: vi.fn(async (rows: unknown[]) => rows) } as unknown as TaskDtoMapper,
    profiles,
    {} as ChatMessageAccess,
    {} as TaskProjectRights,
    {
      assertTaskProjectVisible: vi.fn(async () => undefined),
      assertMembersAllowed: vi.fn(async () => undefined),
      assertNodeAllowed: vi.fn(async () => undefined),
      lockNodeStructure: vi.fn(async () => undefined),
      lockProject: vi.fn(async () => undefined),
      numberContext: vi.fn(async () => ({ projects: [], nodes: [] })),
    } as unknown as ProjectReader,
    {
      prepareCreate: vi.fn(async (arg: { input: Record<string, unknown> }) => ({ ...arg.input })),
      definitions: vi.fn(async () => []),
      refsMany: vi.fn(async (list: unknown[]) => list.map(() => [])),
    } as unknown as CustomFieldRegistry,
    formulas,
    policy,
    {
      planOnCreate: vi.fn(async () => ({ ok: true as const, issue: async () => ({}) })),
    } as unknown as NumberIssue,
    press,
    { assertCreate: vi.fn(async () => undefined) } as unknown as TaskCreationScope,
    holders,
    undefined,
    deciders,
    logger as never,
  );
  return { service, createdRecords, emitted, press, deciders, formulas, logger };
}

describe('Ветки старта при создании задач (#1808 Р6, Р8)', () => {
  const partBranch: WorkflowStartBranch = {
    id: BRANCH_PART_TIME,
    name: 'Неполная ставка',
    toStageId: STAGE_CONFIRM,
    condition: WORK_RATE_LT_1,
    formMode: 'custom',
    form: PART_TIME_FORM,
  };

  it('Оля (0.5): стартует в done «На подтверждении» с вчерашней датой и решающим-руководителем; без часов — 422', async () => {
    const type = makeType([partBranch]);
    const h = setupCreateHarness({
      type,
      evaluateBatch: async () => [{ value: true, error: null }],
    });

    // Попытка пропустить обязательные `Трудозатраты` ветки (I8) → 422.
    await expect(
      h.service.create(makeUser(OLYA_ID), {
        title: 'Переработка Оли',
        typeId: TYPE_ID,
        customFields: { [CF_DATE]: '2020-01-10' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED });

    // С заполненными `Трудозатратами` и вчерашней датой: старт в `done`, decider = руководитель (не финдиректор).
    await h.service.create(makeUser(OLYA_ID), {
      title: 'Переработка Оли',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2020-01-10', [CF_HOURS]: 120 },
    });
    expect(h.createdRecords).toHaveLength(1);
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_CONFIRM,
      systemState: 'done',
      creationBranchId: BRANCH_PART_TIME,
      completedAt: null,
    });
    expect(h.createdRecords[0]?.resultIssuedAt).toBeInstanceOf(Date);
    expect(h.press.ensureForStage).toHaveBeenCalledTimes(1);
    const createdEvent = h.emitted.find((e) => e.event === TASK_EVENTS.CREATED);
    expect(createdEvent?.payload.deciderIds).toEqual([MANAGER_ID]);
  });

  it('Петя (1.0 / null): ветка не срабатывает → базовая форма (вчерашняя дата 422) и старт в На разрешении', async () => {
    const type = makeType([partBranch]);
    const h = setupCreateHarness({
      type,
      evaluateBatch: async () => [{ value: false, error: null }],
    });

    // Вчерашняя дата на основной форме блокируется `minDate: 'today'`.
    await expect(
      h.service.create(makeUser(PETYA_ID), {
        title: 'Переработка Пети',
        typeId: TYPE_ID,
        customFields: { [CF_DATE]: '2020-01-10' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROCESS_TYPE_DATE_IN_PAST });

    // Будущая дата без `Трудозатрат` проходит в начальную стадию к финдиректору.
    await h.service.create(makeUser(PETYA_ID), {
      title: 'Переработка Пети',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2030-05-01' },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_APPROVE,
      systemState: 'backlog',
      creationBranchId: null,
      completedAt: null,
      resultIssuedAt: null,
    });
    const createdEvent = h.emitted.find((e) => e.event === TASK_EVENTS.CREATED);
    expect(createdEvent?.payload.deciderIds).toEqual([FINDIR_ID]);
  });

  it('ветка с self-условием: форма shared, в Фазе B рождается в целевой стадии с приоритетом над body.stageId', async () => {
    const selfBranch: WorkflowStartBranch = {
      id: BRANCH_HIGH_SUM,
      name: 'Крупная сумма',
      toStageId: STAGE_DIRECTOR,
      condition: SELF_SUM_GT_10000,
      formMode: 'shared',
    };
    const type = makeType([selfBranch]);
    const h = setupCreateHarness({
      type,
      evaluateBatch: async (_kind, _id, _asts, opts) => {
        const sum = Number(opts?.hostData?.values?.[CF_SUM] ?? 0);
        return [{ value: sum > 10_000, error: null }];
      },
    });

    await h.service.create(makeUser(PETYA_ID), {
      title: 'Крупная заявка',
      typeId: TYPE_ID,
      stageId: STAGE_APPROVE,
      customFields: { [CF_DATE]: '2030-05-01', [CF_SUM]: 15_000 },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_DIRECTOR,
      systemState: 'active',
      creationBranchId: BRANCH_HIGH_SUM,
    });
  });

  it('старт напрямую в closed: ставит completedAt, пропускает press.ensureForStage и deciderIds', async () => {
    const closedBranch: WorkflowStartBranch = {
      id: BRANCH_AUTO_CLOSE,
      name: 'Автозакрытие',
      toStageId: STAGE_CLOSED,
      condition: WORK_RATE_LT_1,
      formMode: 'shared',
    };
    const type = makeType([closedBranch]);
    const h = setupCreateHarness({
      type,
      evaluateBatch: async () => [{ value: true, error: null }],
    });

    await h.service.create(makeUser(OLYA_ID), {
      title: 'Закрытая сразу',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2030-05-01' },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_CLOSED,
      systemState: 'closed',
      creationBranchId: BRANCH_AUTO_CLOSE,
    });
    expect(h.createdRecords[0]?.completedAt).toBeInstanceOf(Date);
    expect(h.press.ensureForStage).not.toHaveBeenCalled();
    expect(h.deciders.idsForStage).not.toHaveBeenCalled();
    const createdEvent = h.emitted.find((e) => e.event === TASK_EVENTS.CREATED);
    expect(createdEvent?.payload.deciderIds).toBeUndefined();
  });

  it('ошибка формулы ветки в рантайме → warn без ПДн и безопасный откат к базовой ветке', async () => {
    const type = makeType([partBranch]);
    const h = setupCreateHarness({
      type,
      evaluateBatch: async () => [{ value: null, error: { code: 'eval_failed', message: 'fail' } }],
    });

    await h.service.create(makeUser(OLYA_ID), {
      title: 'Фолбэк при сбое формулы',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2030-05-01' },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_APPROVE,
      creationBranchId: null,
    });
    expect(h.logger.warn).toHaveBeenCalledWith(
      { workflowId: WF_ID, branchId: BRANCH_PART_TIME, errorCode: 'eval_failed' },
      expect.any(String),
    );
  });
});
