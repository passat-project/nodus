import { vi } from 'vitest';
import {
  normalizeTypeConfig,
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

/** Общие фикстуры и харнес для тестов веток старта создания задач (#1808 Р6, Р8). */

export const TYPE_ID = '11111111-1111-4111-8111-111111111111';
export const WF_ID = '22222222-2222-4222-8222-222222222222';
export const STAGE_APPROVE = '33333333-3333-4333-8333-333333333331';
export const STAGE_CONFIRM = '33333333-3333-4333-8333-333333333332';
export const STAGE_CLOSED = '33333333-3333-4333-8333-333333333333';
export const STAGE_DIRECTOR = '33333333-3333-4333-8333-333333333334';
export const BRANCH_PART_TIME = '44444444-4444-4444-8444-444444444441';
export const BRANCH_HIGH_SUM = '44444444-4444-4444-8444-444444444442';
export const BRANCH_AUTO_CLOSE = '44444444-4444-4444-8444-444444444443';
export const CF_DATE = '55555555-5555-4555-8555-555555555551';
export const CF_HOURS = '55555555-5555-4555-8555-555555555552';
export const CF_SUM = '55555555-5555-4555-8555-555555555553';
export const OLYA_ID = '66666666-6666-4666-8666-666666666661';
export const PETYA_ID = '66666666-6666-4666-8666-666666666662';
export const MANAGER_ID = '66666666-6666-4666-8666-666666666663';
export const FINDIR_ID = '66666666-6666-4666-8666-666666666664';
export const TASK_ID = '88888888-8888-4888-8888-888888888881';

/** Основная форма «Переработка» (полная ставка): дата не раньше сегодня, трудозатраты не требуются. */
export const FULL_TIME_FORM: CreationForm = {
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
export const PART_TIME_FORM: CreationForm = {
  fields: [
    { key: `cf.${CF_DATE}`, label: 'Дата переработки', required: true, preset: null },
    { key: `cf.${CF_HOURS}`, label: 'Трудозатраты', required: true, preset: null },
  ],
  chips: [],
};

/** Формула условия ветки для неполной ставки сотрудника. */
export const WORK_RATE_LT_1: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

/** Формула условия ветки по сумме в создаваемой задаче (`self`). */
export const SELF_SUM_GT_10000: FormulaNode = {
  kind: 'op',
  op: 'gt',
  args: [
    { kind: 'field', source: { kind: 'self' }, number: 10 },
    { kind: 'literal', value: 10_000 },
  ],
};

/** Фикстура живых стадий маршрута для тестов веток старта. */
export const START_BRANCH_STAGES: CatalogStage[] = [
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

/** Собирает фикстуру типа процесса с заданными ветками старта. */
export function makeStartBranchType(startBranches: WorkflowStartBranch[]): ProcessType {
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

/** Собирает тестового пользователя по идентификатору. */
export function makeStartBranchUser(id: string): AuthUser {
  return { id, email: `${id}@passat.by`, displayName: id, permissions: [] } as unknown as AuthUser;
}

/** Результат сборки тестового харнеса создания задач с ветками старта. */
export interface StartBranchCreateHarness {
  service: TasksService;
  createdRecords: Array<Record<string, unknown>>;
  emitted: Array<{ event: string; payload: Record<string, unknown> }>;
  press: WorkflowPress;
  deciders: TaskDeciders;
  formulas: FormulaCells;
  logger: { setContext: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
}

/** Собирает окружение `TasksService` с перехватом `repo.create`, `press`, `deciders` и `eventBus`. */
export function setupStartBranchCreateHarness(opts: {
  type: ProcessType;
  evaluateBatch: NonNullable<FormulaCells['evaluateBatch']>;
  stages?: readonly CatalogStage[];
}): StartBranchCreateHarness {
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
    liveStages: vi.fn(async () => opts.stages ?? START_BRANCH_STAGES),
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
