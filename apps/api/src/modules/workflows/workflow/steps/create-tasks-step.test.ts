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
import { createTasksStep, runCreateTasks, type CreateTasksDeps } from './create-tasks-step.js';
import type { StepRunContext } from './step-runner.service.js';

/** Шаг «Создать задачи по шаблону» (#436): режимы, места, исполнитель и
 *  защита от повтора — отказ шага не оставляет созданного. */

type CreateTasksStep = Extract<CatalogStep, { kind: 'create_tasks' }>;

const TX = { tx: true } as never;
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const FIELD = '00000000-0000-4000-8000-0000000000c1';
const ACTOR = '00000000-0000-4000-8000-0000000000d1';
/** Подразделения шага — галочки «кому направить задание». */
const DEPT_1 = '00000000-0000-4000-8000-0000000000e1';
const DEPT_2 = '00000000-0000-4000-8000-0000000000e2';
const DEPT_3 = '00000000-0000-4000-8000-0000000000e3';
const DEPT_4 = '00000000-0000-4000-8000-0000000000e4';
/** Сотрудники: отмеченные галочки и исполнители из окна. */
const USER_1 = '00000000-0000-4000-8000-0000000000f1';
const USER_2 = '00000000-0000-4000-8000-0000000000f2';
const USER_3 = '00000000-0000-4000-8000-0000000000f3';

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

const perValue = { kind: 'per_value', source: { kind: 'departments', ids: [DEPT_1, DEPT_2] } };
/** Варианты галочек окна: значения источника и их подписи. */
const PICK_LABELS = new Map(
  [DEPT_1, DEPT_2, USER_1, USER_2].map((value) => [value, `label:${value}`] as const),
);

function harness(
  overrides: Partial<CreateTasksDeps> = {},
  opts: { template?: TaskTemplate | null } = {},
) {
  const creator = {
    create: vi.fn(async (_tx: unknown, input: StepTaskCreateInput) => ({
      id: `created-${input.origin.valueKey ?? 'single'}`,
      name: input.title,
    })),
    lockSource: vi.fn(async () => void 0),
    openOrigins: vi.fn(async (): Promise<StepOpenOrigin[]> => []),
  };
  const deps: CreateTasksDeps = {
    creator,
    template: vi.fn(async () => (opts.template === undefined ? template() : opts.template)),
    source: source(),
    pickOptions: vi.fn(async () => PICK_LABELS),
    title: vi.fn(async () => 'Проверить смету'),
    fields: vi.fn(async () => ({ deadline: null, customFields: {} })),
    people: vi.fn(async () => null),
    heads: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, `head:${id}`]))),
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
      { picks: [DEPT_1, DEPT_2, DEPT_1] },
      deps,
    );

    expect(created).toHaveLength(2);
    expect(createdInput(creator, 0).title).toBe(`Проверить смету → label:${DEPT_1}`);
    expect(createdInput(creator, 1).title).toBe(`Проверить смету → label:${DEPT_2}`);
    expect(createdInput(creator, 0).origin.valueKey).toBe(DEPT_1);
    expect(createdInput(creator, 1).origin.valueKey).toBe(DEPT_2);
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
    const forged = [
      [DEPT_1, USER_3],
      [USER_3, DEPT_1],
    ];
    for (const picks of forged) {
      await expect(
        runCreateTasks(TX, step({ mode: perValue }), { picks }, deps),
      ).rejects.toMatchObject({
        code: ErrorCode.WORKFLOW_STEP_FAILED,
        details: { reason: 'step_input_missing' },
      });
    }
    expect(creator.create).not.toHaveBeenCalled();
  });
});

describe('runCreateTasks — защита от повтора (#436)', () => {
  it('строка-источник лочится до чтения открытых происхождений', async () => {
    const { deps, creator } = harness();

    await runCreateTasks(TX, step(), undefined, deps);

    expect(creator.lockSource).toHaveBeenCalledWith(TX, { kind: 'task', id: 'task-1' });
    // Лок до чтения: иначе два параллельных нажатия (вложенный шаг «для
    // каждой») прочли бы «открытых нет» и создали дубль.
    expect(creator.lockSource.mock.invocationCallOrder[0]!).toBeLessThan(
      creator.openOrigins.mock.invocationCallOrder[0]!,
    );
  });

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
      { taskId: 'open-1', name: 'АР', valueKey: DEPT_1 },
      { taskId: 'open-2', name: 'ВК', valueKey: DEPT_4 },
    ]);

    await expect(
      runCreateTasks(TX, step({ mode: perValue }), { picks: [DEPT_1, DEPT_2] }, deps),
    ).rejects.toMatchObject({
      details: { reason: 'still_open', record: { id: 'open-1', name: 'АР' } },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('«по каждому»: неотмеченное открытое значение не мешает', async () => {
    const { deps, creator } = harness();
    creator.openOrigins.mockResolvedValue([{ taskId: 'open-2', name: 'ВК', valueKey: DEPT_4 }]);

    const created = await runCreateTasks(TX, step({ mode: perValue }), { picks: [DEPT_1] }, deps);

    expect(created).toHaveLength(1);
    expect(createdInput(creator).origin.valueKey).toBe(DEPT_1);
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
  it('архивный и удалённый шаблон — template_missing', async () => {
    const archived = harness(
      {},
      { template: template({ archivedAt: '2026-11-01T00:00:00.000Z' }) },
    );
    await expect(runCreateTasks(TX, step(), undefined, archived.deps)).rejects.toMatchObject({
      details: { reason: 'template_missing' },
    });
    expect(archived.creator.create).not.toHaveBeenCalled();
    const gone = harness({}, { template: null });
    await expect(runCreateTasks(TX, step(), undefined, gone.deps)).rejects.toMatchObject({
      details: { reason: 'template_missing' },
    });
  });
});

describe('runCreateTasks — место задачи (#436)', () => {
  const windowFolder = step({ place: { kind: 'window_folder' } });
  const refFolder = step({ place: { kind: 'ref_field', field: `cf.${FIELD}` } });

  it('папка этой записи — узел исходной записи, у записи-папки — её id', async () => {
    const { deps, creator } = harness();
    await runCreateTasks(TX, step(), undefined, deps);
    expect(createdInput(creator).nodeId).toBe('folder-1');
    const node = harness({ source: source({ kind: 'node', id: 'node-1', nodeId: null }) });
    await runCreateTasks(TX, step(), undefined, node.deps);
    expect(createdInput(node.creator).nodeId).toBe('node-1');
  });

  it('папка из окна без выбранной папки или у записи без проекта — step_input_missing', async () => {
    const { deps, creator } = harness();
    await expect(runCreateTasks(TX, windowFolder, {}, deps)).rejects.toMatchObject({
      details: { reason: 'step_input_missing' },
    });
    expect(creator.create).not.toHaveBeenCalled();
    const noProject = harness({ source: source({ projectId: null }) });
    await expect(
      runCreateTasks(TX, windowFolder, { nodeId: 'node-7' }, noProject.deps),
    ).rejects.toMatchObject({ details: { reason: 'step_input_missing' } });
    expect(noProject.creator.create).not.toHaveBeenCalled();
  });

  it('папка из поля у записи без проекта — record_unsupported', async () => {
    const { deps, creator } = harness({
      source: source({ projectId: null }),
      refNode: vi.fn(async () => 'folder-9'),
    });
    await expect(runCreateTasks(TX, refFolder, undefined, deps)).rejects.toMatchObject({
      details: { reason: 'record_unsupported' },
    });
    expect(deps.refNode).not.toHaveBeenCalled();
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('папка из окна — узел из ввода кнопки', async () => {
    const { deps, creator } = harness();
    await runCreateTasks(TX, windowFolder, { nodeId: 'node-7' }, deps);
    expect(createdInput(creator).nodeId).toBe('node-7');
  });

  it('папка из поля — значение ссылки исходной записи', async () => {
    const { deps, creator } = harness({ refNode: vi.fn(async () => 'folder-9') });
    await runCreateTasks(TX, refFolder, undefined, deps);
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

describe('runCreateTasks — исполнитель каждой задачи (#436)', () => {
  const peopleRule = {
    kind: 'people' as const,
    people: { kind: 'record' as const, role: 'creator' as const },
  };
  /** Окружение с правилом исполнителя шаблона. */
  const withRule = (assignee: TaskTemplate['assignee'], overrides: Partial<CreateTasksDeps> = {}) =>
    harness(overrides, { template: template({ assignee }) });
  /** Окружение с правилом «из записи» и человеком источника. */
  const withPeople = (person: string | null, editable = false) =>
    withRule({ ...peopleRule, editable }, { people: vi.fn(async () => person) });

  it('«выбирают в окне» без ввода — step_input_missing', async () => {
    const { deps, creator } = withRule({ kind: 'ask' });
    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'step_input_missing' },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('«выбирают в окне» — исполнитель из ввода окна (ключ одиночной — "")', async () => {
    const { deps, creator } = withRule({ kind: 'ask' });
    await runCreateTasks(TX, step(), { assignees: { '': USER_1 } }, deps);
    expect(createdInput(creator).assigneeId).toBe(USER_1);
  });

  it('«выбирают в окне»: свой у каждой задачи, без ввода хотя бы у одной — отказ', async () => {
    const { deps, creator } = withRule({ kind: 'ask' });
    await runCreateTasks(
      TX,
      step({ mode: perValue }),
      { picks: [DEPT_1, DEPT_2], assignees: { [DEPT_1]: USER_1, [DEPT_2]: USER_2 } },
      deps,
    );
    expect(createdInput(creator, 0).assigneeId).toBe(USER_1);
    expect(createdInput(creator, 1).assigneeId).toBe(USER_2);
    // Отказ шага — исключение: созданное до него откатывает транзакция нажатия.
    await expect(
      runCreateTasks(
        TX,
        step({ mode: perValue }),
        { picks: [DEPT_1, DEPT_2], assignees: { [DEPT_1]: USER_1 } },
        deps,
      ),
    ).rejects.toMatchObject({ details: { reason: 'step_input_missing' } });
  });

  it('«отмеченный сотрудник» — исполнитель равен значению', async () => {
    const { deps, creator } = withRule({ kind: 'picked', editable: false });
    await runCreateTasks(TX, step({ mode: perValue }), { picks: [USER_1, USER_2] }, deps);
    expect(createdInput(creator, 0).assigneeId).toBe(USER_1);
    expect(createdInput(creator, 1).assigneeId).toBe(USER_2);
  });

  it('«из записи, поля или роли» — человек источника на все задачи', async () => {
    const { deps, creator } = withPeople(USER_3);
    await runCreateTasks(TX, step({ mode: perValue }), { picks: [DEPT_1, DEPT_2] }, deps);
    expect(deps.people).toHaveBeenCalledTimes(1);
    expect(createdInput(creator, 0).assigneeId).toBe(USER_3);
    expect(createdInput(creator, 1).assigneeId).toBe(USER_3);
  });

  it('«из записи» без человека — people_empty, постановщик не подставляется', async () => {
    const { deps, creator } = withPeople(null);
    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'people_empty' },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('правило без замены в окне — ввод исполнителя игнорируется', async () => {
    const { deps, creator } = withPeople(USER_3);
    await runCreateTasks(TX, step(), { assignees: { '': USER_1 } }, deps);
    expect(createdInput(creator).assigneeId).toBe(USER_3);
  });

  it('editable — окно заменяет исполнителя только у отмеченной задачи', async () => {
    const { deps, creator } = withRule({ kind: 'picked_head', editable: true });
    await runCreateTasks(
      TX,
      step({ mode: perValue }),
      { picks: [DEPT_1, DEPT_2], assignees: { [DEPT_2]: USER_1 } },
      deps,
    );
    expect(createdInput(creator, 0).assigneeId).toBe(`head:${DEPT_1}`);
    expect(createdInput(creator, 1).assigneeId).toBe(USER_1);
  });

  it('«руководитель подразделения»: четыре галочки — четыре задачи с разными руководителями', async () => {
    const departments = [DEPT_1, DEPT_2, DEPT_3, DEPT_4];
    const { deps, creator } = withRule(
      { kind: 'picked_head', editable: false },
      {
        pickOptions: vi.fn(async () => new Map(departments.map((id) => [id, `label:${id}`]))),
      },
    );
    const created = await runCreateTasks(
      TX,
      step({ mode: { kind: 'per_value', source: { kind: 'departments', ids: departments } } }),
      { picks: departments },
      deps,
    );
    expect(created).toHaveLength(4);
    expect(deps.heads).toHaveBeenCalledTimes(1);
    expect(deps.heads).toHaveBeenCalledWith(departments);
    departments.forEach((id, index) => {
      expect(createdInput(creator, index).assigneeId).toBe(`head:${id}`);
    });
  });

  it('«руководитель подразделения»: у подразделения нет руководителя — people_empty', async () => {
    const { deps, creator } = withRule(
      { kind: 'picked_head', editable: false },
      {
        heads: vi.fn(async () => new Map()),
      },
    );
    await expect(
      runCreateTasks(TX, step({ mode: perValue }), { picks: [DEPT_1] }, deps),
    ).rejects.toMatchObject({ details: { reason: 'people_empty' } });
    expect(creator.create).not.toHaveBeenCalled();
  });
});

describe('runCreateTasks — тип не разрешён в месте (#665)', () => {
  it('PROCESS_TYPE_PROJECT_REQUIRED и NOT_ALLOWED_IN_PROJECT — причина шага type_not_allowed', async () => {
    const { deps, creator } = harness();
    creator.create.mockRejectedValue(
      new DomainException(ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED, 'Process type is not allowed'),
    );
    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'type_not_allowed' },
    });
    creator.create.mockRejectedValue(
      new DomainException(
        ErrorCode.PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT,
        'Process type is not allowed in this project',
      ),
    );
    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'type_not_allowed' },
    });
  });

  it('другой отказ создания не подменяется причиной шага', async () => {
    const { deps, creator } = harness();
    creator.create.mockRejectedValue(
      new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown or inactive user'),
    );

    await expect(runCreateTasks(TX, step(), undefined, deps)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });
});

/** Окружение `createTasksStep`: выборка-источник, формулы, люди и отказ. */
function stepHarness(people: string[] = ['owner-1']) {
  const runtime = { matching: vi.fn(async () => ({ records: [source()] })) };
  const runner = {
    people: vi.fn(async () => people),
    text: vi.fn(async () => 'Проверить смету'),
    values: vi.fn(async () => ({ deadline: null, customFields: {} })),
    failure: vi.fn(
      async (...args: unknown[]) =>
        new DomainException(ErrorCode.WORKFLOW_STEP_FAILED, String(args[4]), {
          reason: args[4],
        }),
    ),
  };
  const { deps, creator } = harness();
  const services = {
    creator,
    templates: { findById: vi.fn(async () => template()) },
    picks: { options: vi.fn(async () => [{ value: 'd1', label: 'АР' }]) },
  };
  const run = (owner: StepRunContext['owner']) =>
    createTasksStep(
      runner as never,
      services as never,
      TX,
      step(),
      '1',
      {
        host: { kind: 'task', id: 'task-1' },
        actor: { id: ACTOR, permissions: [] },
        owner,
        depth: 0,
        transition: async () => void 0,
      },
      runtime as never,
    );
  return { deps, creator, runner, run };
}

describe('createTasksStep — постановщик (#436)', () => {
  it('правило: постановщик — ответственный исходной записи', async () => {
    const h = stepHarness(['owner-1']);

    await h.run({ kind: 'rule', id: 'rule-1', name: 'Правило' });

    expect(h.runner.people).toHaveBeenCalledWith(
      TX,
      { kind: 'task', id: 'task-1' },
      { kind: 'record', role: 'assignee' },
    );
    expect(createdInput(h.creator).creatorId).toBe('owner-1');
  });

  it('правило без ответственного: постановщик — владелец правила', async () => {
    const h = stepHarness([]);

    await h.run({ kind: 'rule', id: 'rule-1', name: 'Правило' });

    expect(createdInput(h.creator).creatorId).toBe(ACTOR);
  });

  it('кнопка: постановщик — нажавший', async () => {
    const h = stepHarness(['owner-1']);

    await h.run({ kind: 'button', buttonKind: 'action', id: 'btn-1', name: 'Создать задания' });

    expect(createdInput(h.creator).creatorId).toBe(ACTOR);
    expect(h.runner.people).not.toHaveBeenCalled();
  });
});
