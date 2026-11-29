/* eslint-disable nodus-internal/max-lines-warn -- исполнитель шага «Создать задачи по шаблону»: режимы × места × отказы — один сценарий нажатия */
import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  workflowStepSchema,
  type CatalogStep,
  type StepFailureReason,
  type TaskTemplate,
} from '@nodus/contracts';

import { DomainException } from '../../../../core/errors/domain-exception.js';
import type {
  StepOpenOrigin,
  StepTaskCreateInput,
} from '../../../../core/ports/workflow-step-target.port.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import { runCreateTasks, type CreateTasksDeps } from './create-tasks-step.js';

/** Шаг «Создать задачи по шаблону» (#436): режимы, места, исполнитель и
 *  защита от повтора — отказ шага не оставляет созданного. */

type CreateTasksStep = Extract<CatalogStep, { kind: 'create_tasks' }>;

const TX = { tx: true } as never;
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const FIELD = '00000000-0000-4000-8000-0000000000c1';
const ACTOR = '00000000-0000-4000-8000-0000000000d1';

const template = (extra: Partial<TaskTemplate> = {}): TaskTemplate => ({
  id: TEMPLATE,
  typeId: TYPE,
  name: 'Задание сметчику',
  title: { kind: 'literal', value: 'Проверить смету' },
  fields: [],
  assignee: null,
  deadline: null,
  sortOrder: 0,
  archivedAt: null,
  ...extra,
});

const source = (extra: Partial<ConditionRecordData> = {}): ConditionRecordData => ({
  kind: 'task',
  id: 'task-1',
  name: 'Комплект АР',
  typeId: TYPE,
  stageId: 'stage-1',
  values: {},
  projectId: 'project-1',
  parentId: null,
  nodeId: 'folder-1',
  ...extra,
});

const step = (extra: Record<string, unknown> = {}): CreateTasksStep =>
  workflowStepSchema.parse({
    kind: 'create_tasks',
    id: 'step-1',
    templateId: TEMPLATE,
    place: { kind: 'same_folder' },
    mode: { kind: 'single' },
    ...extra,
  }) as CreateTasksStep;

const perValue = { kind: 'per_value', source: { kind: 'departments' } };

function harness(
  overrides: Partial<CreateTasksDeps> = {},
  opts: { template?: TaskTemplate | null } = {},
) {
  const creator = {
    create: vi.fn(async (_tx: unknown, input: StepTaskCreateInput) => ({
      id: `created-${input.origin.valueKey ?? 'single'}`,
      name: input.title,
    })),
    openOrigins: vi.fn(async (): Promise<StepOpenOrigin[]> => []),
  };
  const deps: CreateTasksDeps = {
    creator,
    template: vi.fn(async () => (opts.template === undefined ? template() : opts.template)),
    source: source(),
    pickOptions: vi.fn(
      async () =>
        new Map(
          ['d1', 'd2', 'user-1', 'user-2'].map((value) => [value, `label:${value}`] as const),
        ),
    ),
    title: vi.fn(async () => 'Проверить смету'),
    fields: vi.fn(async () => ({ deadline: null, customFields: {} })),
    people: vi.fn(async () => null),
    refNode: vi.fn(async () => null),
    creatorId: ACTOR,
    origin: { ownerKind: 'button', ownerId: 'button-1', ownerName: 'Создать задания' },
    fail: async (reason: StepFailureReason, record?: { id: string; name: string } | null) =>
      new DomainException(ErrorCode.WORKFLOW_STEP_FAILED, reason, {
        reason,
        ...(record ? { record } : {}),
      }),
    ...overrides,
  };
  return { deps, creator };
}

/** Ввод созданной задачи (аргумент `creator.create`). */
const createdInput = (
  creator: ReturnType<typeof harness>['creator'],
  index = 0,
): StepTaskCreateInput => creator.create.mock.calls[index]![1];

describe('runCreateTasks — одна задача (#436)', () => {
  it('single создаёт одну задачу с происхождением шага', async () => {
    const { deps, creator } = harness();
    const created = await runCreateTasks(TX, step(), undefined, deps);

    expect(created).toEqual([{ id: 'created-single', name: 'Проверить смету' }]);
    expect(creator.create).toHaveBeenCalledTimes(1);
    expect(createdInput(creator)).toEqual({
      typeId: TYPE,
      title: 'Проверить смету',
      projectId: 'project-1',
      nodeId: 'folder-1',
      parentId: null,
      assigneeId: null,
      deadline: null,
      customFields: {},
      creatorId: ACTOR,
      origin: {
        sourceKind: 'task',
        sourceId: 'task-1',
        ownerKind: 'button',
        ownerId: 'button-1',
        ownerName: 'Создать задания',
        stepId: 'step-1',
        valueKey: null,
      },
    });
  });

  it('«по каждому»: задача на значение, название «база → подпись», valueKey значения', async () => {
    const { deps, creator } = harness();
    const created = await runCreateTasks(
      TX,
      step({ mode: perValue }),
      { picks: ['d1', 'd2', 'd1'] },
      deps,
    );

    expect(created).toHaveLength(2);
    expect(createdInput(creator, 0).title).toBe('Проверить смету → label:d1');
    expect(createdInput(creator, 1).title).toBe('Проверить смету → label:d2');
    expect(createdInput(creator, 0).origin.valueKey).toBe('d1');
    expect(createdInput(creator, 1).origin.valueKey).toBe('d2');
  });

  it('«по каждому» без отмеченных — step_input_missing, ничего не создано', async () => {
    const { deps, creator } = harness();
    await expect(
      runCreateTasks(TX, step({ mode: perValue }), { picks: [] }, deps),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { reason: 'step_input_missing' },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('«по каждому» с чужим значением — step_input_missing (подделка ввода)', async () => {
    const { deps, creator } = harness();
    await expect(
      runCreateTasks(TX, step({ mode: perValue }), { picks: ['d1', 'fake'] }, deps),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { reason: 'step_input_missing' },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('«по каждому» с одним чужим значением — не создаёт и годные значения', async () => {
    const { deps, creator } = harness();
    await expect(
      runCreateTasks(TX, step({ mode: perValue }), { picks: ['fake', 'd1'] }, deps),
    ).rejects.toMatchObject({ details: { reason: 'step_input_missing' } });
    expect(creator.create).not.toHaveBeenCalled();
  });
});

describe('runCreateTasks — защита от повтора (#436)', () => {
  it('single: созданное этой кнопкой ещё не закрыто — still_open с задачей', async () => {
    const { deps, creator } = harness();
    creator.openOrigins.mockResolvedValue([
      { taskId: 'open-1', name: 'Проверить смету', valueKey: null },
    ]);

    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'still_open', record: { id: 'open-1', name: 'Проверить смету' } },
    });
    expect(creator.openOrigins).toHaveBeenCalledWith(TX, { kind: 'task', id: 'task-1' }, 'step-1');
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('«по каждому»: отмеченное уже выданное значение — still_open', async () => {
    const { deps, creator } = harness();
    creator.openOrigins.mockResolvedValue([
      { taskId: 'open-1', name: 'АР', valueKey: 'd1' },
      { taskId: 'open-2', name: 'ВК', valueKey: 'd9' },
    ]);

    await expect(
      runCreateTasks(TX, step({ mode: perValue }), { picks: ['d1', 'd2'] }, deps),
    ).rejects.toMatchObject({
      details: { reason: 'still_open', record: { id: 'open-1', name: 'АР' } },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('«по каждому»: неотмеченное открытое значение не мешает', async () => {
    const { deps, creator } = harness();
    creator.openOrigins.mockResolvedValue([{ taskId: 'open-2', name: 'ВК', valueKey: 'd9' }]);

    const created = await runCreateTasks(TX, step({ mode: perValue }), { picks: ['d1'] }, deps);

    expect(created).toHaveLength(1);
    expect(createdInput(creator).origin.valueKey).toBe('d1');
  });

  it('untilClosed=false: открытые задачи не мешают и не читаются', async () => {
    const { deps, creator } = harness();
    creator.openOrigins.mockResolvedValue([
      { taskId: 'open-1', name: 'Проверить смету', valueKey: null },
    ]);

    const created = await runCreateTasks(TX, step({ untilClosed: false }), undefined, deps);

    expect(created).toHaveLength(1);
    expect(creator.openOrigins).not.toHaveBeenCalled();
  });
});

describe('runCreateTasks — шаблон (#436)', () => {
  it('архивный шаблон — template_missing', async () => {
    const { deps, creator } = harness(
      {},
      { template: template({ archivedAt: '2026-11-01T00:00:00.000Z' }) },
    );
    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'template_missing' },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('удалённый шаблон — template_missing', async () => {
    const { deps } = harness({}, { template: null });
    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'template_missing' },
    });
  });
});

describe('runCreateTasks — место задачи (#436)', () => {
  it('папка этой записи — узел исходной записи', async () => {
    const { deps, creator } = harness();
    await runCreateTasks(TX, step(), undefined, deps);
    expect(createdInput(creator).nodeId).toBe('folder-1');
  });

  it('папка этой записи — у записи-папки её собственный id', async () => {
    const { deps, creator } = harness({
      source: source({ kind: 'node', id: 'node-1', nodeId: null }),
    });
    await runCreateTasks(TX, step(), undefined, deps);
    expect(createdInput(creator).nodeId).toBe('node-1');
  });

  it('папка из окна без выбранной папки — step_input_missing', async () => {
    const { deps, creator } = harness();
    await expect(
      runCreateTasks(TX, step({ place: { kind: 'window_folder' } }), {}, deps),
    ).rejects.toMatchObject({ details: { reason: 'step_input_missing' } });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('папка из окна — узел из ввода кнопки', async () => {
    const { deps, creator } = harness();
    await runCreateTasks(
      TX,
      step({ place: { kind: 'window_folder' } }),
      { nodeId: 'node-7' },
      deps,
    );
    expect(createdInput(creator).nodeId).toBe('node-7');
  });

  it('папка из поля — значение ссылки исходной записи', async () => {
    const { deps, creator } = harness({ refNode: vi.fn(async () => 'folder-9') });
    await runCreateTasks(
      TX,
      step({ place: { kind: 'ref_field', field: `cf.${FIELD}` } }),
      undefined,
      deps,
    );
    expect(deps.refNode).toHaveBeenCalledWith(`cf.${FIELD}`);
    expect(createdInput(creator).nodeId).toBe('folder-9');
  });

  it('подзадача у письма — record_unsupported', async () => {
    const { deps, creator } = harness({ source: source({ kind: 'letter' }) });
    await expect(
      runCreateTasks(TX, step({ place: { kind: 'subtask' } }), undefined, deps),
    ).rejects.toMatchObject({ details: { reason: 'record_unsupported' } });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('подзадача задачи — родитель и папка исходной задачи', async () => {
    const { deps, creator } = harness();
    await runCreateTasks(TX, step({ place: { kind: 'subtask' } }), undefined, deps);
    expect(createdInput(creator).parentId).toBe('task-1');
    expect(createdInput(creator).nodeId).toBe('folder-1');
  });

  it('связанная задача — связь с исходной записью', async () => {
    const { deps, creator } = harness();
    await runCreateTasks(
      TX,
      step({ place: { kind: 'related', relation: 'blocks' } }),
      undefined,
      deps,
    );
    expect(createdInput(creator).relation).toEqual({ kind: 'blocks', toTaskId: 'task-1' });
  });
});

describe('runCreateTasks — исполнитель (#436)', () => {
  it('«выбирают в окне» без исполнителя — step_input_missing', async () => {
    const { deps, creator } = harness({}, { template: template({ assignee: { kind: 'window' } }) });
    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'step_input_missing' },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('«выбирают в окне» — исполнитель из ввода кнопки', async () => {
    const { deps, creator } = harness({}, { template: template({ assignee: { kind: 'window' } }) });
    await runCreateTasks(TX, step(), { assigneeId: 'user-1' }, deps);
    expect(createdInput(creator).assigneeId).toBe('user-1');
  });

  it('«отмеченный сотрудник» — исполнитель равен значению', async () => {
    const { deps, creator } = harness({}, { template: template({ assignee: { kind: 'picked' } }) });
    await runCreateTasks(TX, step({ mode: perValue }), { picks: ['user-1', 'user-2'] }, deps);
    expect(createdInput(creator, 0).assigneeId).toBe('user-1');
    expect(createdInput(creator, 1).assigneeId).toBe('user-2');
  });

  it('«из записи, поля или роли» — человек источника', async () => {
    const { deps, creator } = harness(
      { people: vi.fn(async () => 'user-7') },
      {
        template: template({
          assignee: { kind: 'people', people: { kind: 'record', role: 'creator' } },
        }),
      },
    );
    await runCreateTasks(TX, step(), undefined, deps);
    expect(createdInput(creator).assigneeId).toBe('user-7');
  });
});
