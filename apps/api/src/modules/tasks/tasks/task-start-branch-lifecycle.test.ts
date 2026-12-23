import { describe, expect, it, vi } from 'vitest';
import {
  effectiveTaskCreationForm,
  ErrorCode,
  normalizeTypeConfig,
  type CreationForm,
  type FormulaNode,
  type ProcessType,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { LetterLock } from '../../correspondence/ports/letter-lock.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { NumberIssue } from '../../custom-fields/ports/number-issue.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type {
  CatalogStage,
  ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import type { RelationsRepository } from '../activity/relations.repository.js';
import type { ChecklistRepository } from '../checklist/checklist.repository.js';
import type { ParticipantsRepository } from '../participants/participants.repository.js';
import type { RecordOriginsRepository } from '../workflow/record-origins.repository.js';
import { TaskStepCreator } from '../workflow/task-step-creator.js';
import { TaskCreatePolicy } from './task-create.policy.js';
import type { TaskCreationScope } from './task-creation-scope.service.js';
import type { TaskFactsRepository } from './task-facts.repository.js';
import { TaskFieldsWriter } from './task-fields.writer.js';
import { TasksRepository } from './tasks.repository.js';

/**
 * Жизненный цикл пиннинга ветки старта задачи (#1808 Р6, Р8):
 * - `PATCH` старой заявки держит правила формы её ветки после смены профиля;
 * - толерантный фолбэк при удалении ветки из маршрута;
 * - `TaskStepCreator`: `button` (actor + trustHost) vs `rule` (actor = undefined + trustHost);
 * - `TasksRepository.setType`: сброс `creationBranchId = null` при смене типа.
 */

const TYPE_ID = '11111111-1111-4111-8111-111111111111';
const WF_ID = '22222222-2222-4222-8222-222222222222';
const STAGE_APPROVE = '33333333-3333-4333-8333-333333333331';
const STAGE_CONFIRM = '33333333-3333-4333-8333-333333333332';
const BRANCH_PART_TIME = '44444444-4444-4444-8444-444444444441';
const CF_DATE = '55555555-5555-4555-8555-555555555551';
const CF_HOURS = '55555555-5555-4555-8555-555555555552';
const OLYA_ID = '66666666-6666-4666-8666-666666666661';
const TASK_ID = '88888888-8888-4888-8888-888888888881';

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

describe('Жизненный цикл creationBranchId и TaskStepCreator (#1808 Р6, Р8)', () => {
  const partBranch: WorkflowStartBranch = {
    id: BRANCH_PART_TIME,
    name: 'Неполная ставка',
    toStageId: STAGE_CONFIRM,
    condition: WORK_RATE_LT_1,
    formMode: 'custom',
    form: PART_TIME_FORM,
  };

  it('PATCH старой заявки Оли держит правила её ветки; удалённая ветка откатывается на базовую', async () => {
    const type = makeType([partBranch]);
    const existingTask = {
      id: TASK_ID,
      number: 101,
      typeId: TYPE_ID,
      stageId: STAGE_CONFIRM,
      creatorId: OLYA_ID,
      assigneeId: OLYA_ID,
      parentId: null,
      projectId: null,
      nodeId: null,
      title: 'Старая переработка',
      description: '',
      deadline: null,
      priority: 'normal',
      plannedMinutes: null,
      fieldLocks: {},
      creationBranchId: BRANCH_PART_TIME,
      customFields: { [CF_DATE]: '2020-01-10', [CF_HOURS]: 120 },
      participants: [],
    };
    const writer = new TaskFieldsWriter(
      {
        lock: vi.fn(async () => undefined),
        findWithParticipants: vi.fn(async () => existingTask),
        updateFields: vi.fn(async () => undefined),
      } as unknown as TasksRepository,
      {
        customFieldsOf: vi.fn(async () => ({ ...existingTask.customFields })),
      } as unknown as TaskFactsRepository,
      { emit: vi.fn(async () => undefined) } as unknown as EventBus,
      { remove: vi.fn(async () => 0) } as unknown as ParticipantsRepository,
      {
        prepareUpdate: vi.fn(
          async (args: { current: Record<string, unknown>; patch: Record<string, unknown> }) => ({
            next: { ...args.current, ...args.patch },
            changes: Object.entries(args.patch).map(([fieldId, to]) => ({
              fieldId,
              from: args.current[fieldId] ?? null,
              to,
            })),
          }),
        ),
      } as unknown as CustomFieldRegistry,
      { lockedFieldIds: vi.fn(async () => new Set()) } as unknown as FormulaCells,
      {
        typeById: vi.fn(async () => type),
        stagesByIds: vi.fn(async () => [STAGES[1]]),
      } as unknown as ProcessCatalogReader,
      {} as ProjectReader,
    );

    // Очистить обязательные в ветке Оли `Трудозатраты` нельзя (422).
    await expect(
      writer.apply(
        {} as TransactionClient,
        { id: OLYA_ID, permissions: [] },
        existingTask,
        { customFields: { [CF_HOURS]: null } },
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED });

    // Вчерашняя дата в ветке Оли (без `minDate: 'today'`) проходит без 422.
    await expect(
      writer.apply(
        {} as TransactionClient,
        { id: OLYA_ID, permissions: [] },
        existingTask,
        { customFields: { [CF_DATE]: '2020-01-09' } },
        [],
      ),
    ).resolves.toBeDefined();

    // Удалённая ветка откатывается на базовую форму.
    expect(effectiveTaskCreationForm(makeType([]), BRANCH_PART_TIME)).toEqual(FULL_TIME_FORM);
  });

  it('TaskStepCreator: button пробрасывает actor+trustHost:true, а фоновое rule передаёт actor:undefined', async () => {
    const type = makeType([partBranch]);
    const evaluateBatch = vi.fn(async () => [{ value: true, error: null }]);
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
    } as unknown as UserProfileReader;
    const tasksRepo = {
      stageKeyAt: vi.fn(async () => '0|hzzzzz:'),
      create: vi.fn(async (data: Record<string, unknown>) => ({
        id: TASK_ID,
        number: 102,
        title: data.title,
        stageId: data.stageId,
        systemState: data.systemState,
        workflowId: WF_ID,
        projectId: null,
        parentId: null,
        nodeId: null,
        source: 'manual',
        sourceId: null,
        confidential: false,
        customFields: data.customFields ?? {},
        deadline: null,
        createdAt: new Date('2026-12-23T10:00:00.000Z'),
      })),
      updateFields: vi.fn(async () => undefined),
    } as unknown as TasksRepository;
    const creator = new TaskStepCreator(
      tasksRepo,
      { createInitial: vi.fn(async () => undefined) } as unknown as ChecklistRepository,
      { ensureForStage: vi.fn(async () => undefined) } as unknown as WorkflowPress,
      {} as RelationsRepository,
      { insert: vi.fn(async () => undefined) } as unknown as RecordOriginsRepository,
      new TaskCreatePolicy(profiles),
      { assertCreate: vi.fn(async () => undefined) } as unknown as TaskCreationScope,
      { emit: vi.fn(async () => undefined) } as unknown as EventBus,
      {
        resolveType: vi.fn(async () => type),
        liveStages: vi.fn(async () => STAGES),
      } as unknown as ProcessCatalogReader,
      {
        numberContext: vi.fn(async () => ({ projects: [], nodes: [] })),
      } as unknown as ProjectReader,
      {
        prepareCreate: vi.fn(async (arg: { input: Record<string, unknown> }) => ({ ...arg.input })),
      } as unknown as CustomFieldRegistry,
      {
        planOnCreate: vi.fn(async () => ({ ok: true as const, issue: async () => ({}) })),
      } as unknown as NumberIssue,
      profiles,
      {} as LetterLock,
      undefined,
      { evaluateBatch } as unknown as FormulaCells,
    );

    const baseInput = {
      typeId: TYPE_ID,
      title: 'Из шага',
      projectId: null,
      nodeId: null,
      parentId: null,
      assigneeId: OLYA_ID,
      deadline: null,
      customFields: { [CF_DATE]: '2020-01-10', [CF_HOURS]: 60 },
      creatorId: OLYA_ID,
    };

    await creator.create({} as TransactionClient, {
      ...baseInput,
      origin: {
        sourceKind: 'task',
        sourceId: TASK_ID,
        ownerKind: 'button',
        ownerId: 'btn-1',
        ownerName: 'Создать',
        stepId: 'step-1',
        valueKey: null,
      },
    });
    expect(evaluateBatch).toHaveBeenLastCalledWith(
      'task',
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        trustHost: true,
        actor: { id: OLYA_ID, permissions: [] },
      }),
    );

    await creator.create({} as TransactionClient, {
      ...baseInput,
      origin: {
        sourceKind: 'task',
        sourceId: TASK_ID,
        ownerKind: 'rule',
        ownerId: 'rule-1',
        ownerName: 'Автоправило',
        stepId: 'step-1',
        valueKey: null,
      },
    });
    expect(evaluateBatch).toHaveBeenLastCalledWith(
      'task',
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        trustHost: true,
        actor: undefined,
      }),
    );
  });

  it('TasksRepository.setType при смене типа сбрасывает creationBranchId в null', async () => {
    const update = vi.fn(async () => ({}));
    const repo = new TasksRepository({} as never);
    await repo.setType({ task: { update } } as unknown as TransactionClient, TASK_ID, {
      typeId: TYPE_ID,
      workflowId: WF_ID,
    });
    expect(update).toHaveBeenCalledWith({
      where: { id: TASK_ID },
      data: { typeId: TYPE_ID, workflowId: WF_ID, creationBranchId: null },
    });
  });
});
