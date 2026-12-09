/* eslint-disable nodus-internal/max-lines-warn -- окно дозаполнения (#436): галочки × исполнитель × папка — один сценарий кнопки */
import { describe, expect, it, vi } from 'vitest';
import {
  workflowStepSchema,
  type CreationForm,
  type ProcessType,
  type TaskTemplate,
  type WorkflowAction,
  type WorkflowStep,
  type WorkflowTransition,
} from '@nodus/contracts';

import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type { StepOpenOrigin } from '../../../../core/ports/workflow-step-target.port.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import { StepInputs } from './step-inputs.service.js';

/** Окно дозаполнения шагов создания задач (#436): что спросить у нажавшего
 *  по шагам кнопки — галочки с «уже выдано», исполнитель, папка. */

const TX = { tx: true } as never;
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const TYPE_ID = '00000000-0000-4000-8000-0000000000a1';
const ACTOR: WorkflowActor = { id: 'bob', permissions: [] };
/** Форма создания типа шаблона (#463): окно рисует по ней. */
const CREATION: CreationForm = {
  fields: [{ key: 'description', label: null, required: true, preset: null }],
  chips: [],
};
const TYPE = {
  id: TYPE_ID,
  category: 'task',
  archivedAt: null,
  creationForm: CREATION,
} as unknown as ProcessType;
/** Подразделения шага — галочки окна. */
const DEPT_1 = '00000000-0000-4000-8000-0000000000e1';
const DEPT_2 = '00000000-0000-4000-8000-0000000000e2';
const DEPT_3 = '00000000-0000-4000-8000-0000000000e3';
const USER_1 = '00000000-0000-4000-8000-0000000000f1';

const source = (extra: Partial<ConditionRecordData> = {}): ConditionRecordData => ({
  kind: 'task',
  id: 'task-1',
  name: 'Комплект АР',
  typeId: null,
  stageId: null,
  values: {},
  projectId: 'project-1',
  parentId: null,
  nodeId: 'folder-1',
  ...extra,
});

const template = (extra: Partial<TaskTemplate> = {}): TaskTemplate => ({
  id: TEMPLATE,
  typeId: TYPE_ID,
  name: 'Задание сметчику',
  title: { kind: 'literal', value: 'Проверить смету' },
  fields: [],
  assignee: null,
  deadline: null,
  sortOrder: 0,
  archivedAt: null,
  ...extra,
});

const step = (raw: Record<string, unknown> = {}): WorkflowStep =>
  workflowStepSchema.parse({
    kind: 'create_tasks',
    id: 'step-1',
    templateId: TEMPLATE,
    place: { kind: 'same_folder' },
    mode: { kind: 'per_value', source: { kind: 'departments', ids: [DEPT_1, DEPT_2, DEPT_3] } },
    ...raw,
  });

const button = { id: 'tr1' } as unknown as WorkflowTransition;

function harness(
  opts: {
    steps?: WorkflowStep[];
    template?: TaskTemplate | null;
    origins?: StepOpenOrigin[];
    options?: { value: string; label: string }[];
    source?: Partial<ConditionRecordData>;
    heads?: Map<string, string>;
    people?: string[];
    /** Срок шаблона: значения шаблона считает `runner.values` (#463). */
    deadline?: string;
  } = {},
) {
  const runtime = {
    matching: vi.fn(async () => ({ records: [source(opts.source)], overflowed: false })),
  };
  const conditions = { runtime: vi.fn(async () => runtime) };
  const workflows = {
    load: vi.fn(async () => ({
      id: 'w1',
      stages: [],
      transitions: [{ id: 'tr1', rules: { steps: opts.steps ?? [step()] } }],
      actions: [{ id: 'act1', rules: { steps: opts.steps ?? [step()] } }],
    })),
  };
  const adapters = {
    get: vi.fn(() => ({ subject: vi.fn(async () => ({ workflowId: 'w1' })) })),
  };
  const templates = {
    findById: vi.fn(async () => (opts.template === undefined ? template() : opts.template)),
  };
  const picks = {
    options: vi.fn(async (...args: unknown[]) => {
      // Источник `employees` списка не отдаёт (#463) — как и настоящий сервис.
      const pick = args[2] as { kind: string };
      if (pick.kind === 'employees') return [];
      return (
        opts.options ?? [
          { value: DEPT_1, label: 'АР' },
          { value: DEPT_2, label: 'КЖ' },
          { value: DEPT_3, label: 'ВК' },
        ]
      );
    }),
    headsOf: vi.fn(async () => opts.heads ?? new Map<string, string>()),
  };
  const targets = {
    find: vi.fn(() => ({ resolvePeople: vi.fn(async () => opts.people ?? []) })),
  };
  const creator = {
    create: vi.fn(),
    openOrigins: vi.fn(async () => opts.origins ?? []),
  };
  const tasks = {
    visibleForMany: vi.fn(async () => new Set(['open-1'])),
    refs: vi.fn(async () => []),
  };
  const profiles = {
    findRefs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, displayName: `Сотрудник ${id}`, avatarUrl: null })),
    ),
  };
  const catalog = {
    typeById: vi.fn(async () => TYPE),
  };
  // Расчёт значений шаблона в окне формы (#463) — в отдельном наборе.
  const runner = {
    text: vi.fn(async () => 'Проверить смету'),
    values: vi.fn(async () => ({
      ...(opts.deadline ? { deadline: opts.deadline } : {}),
      customFields: {},
    })),
  };
  const service = new StepInputs(
    conditions as never,
    workflows as never,
    adapters as never,
    templates as never,
    picks as never,
    targets as never,
    creator as never,
    tasks as never,
    profiles as never,
    catalog as never,
    runner as never,
  );
  return {
    service,
    workflows,
    conditions,
    templates,
    picks,
    targets,
    creator,
    tasks,
    profiles,
    catalog,
    runner,
  };
}

const decorate = (
  service: StepInputs,
  buttons: { transitions: WorkflowTransition[]; actions: WorkflowAction[] } = {
    transitions: [button],
    actions: [],
  },
) => service.decorate(TX, { kind: 'task', id: 'task-1' }, ACTOR, buttons);

describe('StepInputs — цена сборки панели (#1109)', () => {
  it('субъект и маршрут читаются по одному разу на decorate, без N+1 по кнопкам', async () => {
    const { service, workflows, conditions } = harness();

    await decorate(service, {
      transitions: [button, { ...button, id: 'transition-2' }],
      actions: [],
    });

    // Один проход на всю панель, а не на каждую кнопку/шаг.
    expect(workflows.load).toHaveBeenCalledTimes(1);
    expect(conditions.runtime).toHaveBeenCalledTimes(1);
  });

  it('без интерактивных шагов ConditionEvaluator.runtime не строится', async () => {
    const { service, workflows, conditions } = harness({
      steps: [
        workflowStepSchema.parse({
          kind: 'set_fields',
          target: { subject: { kind: 'self' } },
          writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
        }),
      ],
    });

    const result = await decorate(service);

    expect(workflows.load).toHaveBeenCalledTimes(1);
    expect(conditions.runtime).not.toHaveBeenCalled();
    expect(result.transitions[0]?.stepInputs).toBeUndefined();
  });
});

describe('StepInputs — галочки «уже выдано» (#436)', () => {
  it('выданное видимое — с задачей, невидимое — без id и имени, остальное пусто', async () => {
    const { service } = harness({
      origins: [
        { taskId: 'open-1', name: 'Задание → АР', valueKey: DEPT_1 },
        { taskId: 'open-2', name: 'Задание → КЖ', valueKey: DEPT_2 },
      ],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toEqual([
      {
        stepId: 'step-1',
        templateName: 'Задание сметчику',
        picks: [
          {
            value: DEPT_1,
            label: 'АР',
            assignee: null,
            issued: { taskId: 'open-1', name: 'Задание → АР' },
          },
          { value: DEPT_2, label: 'КЖ', assignee: null, issued: { taskId: null, name: null } },
          { value: DEPT_3, label: 'ВК', assignee: null, issued: null },
        ],
        assignee: null,
        defaultAssignee: null,
        folder: false,
        projectId: 'project-1',
        pickPeople: false,
        rows: false,
        rowDefaults: null,
        form: null,
      },
    ]);
  });

  it('открытых задач шага нет — «уже выдано» пусто', async () => {
    const { service, creator } = harness({ origins: [] });
    const [transition] = (
      await decorate(service, {
        transitions: [button],
        actions: [],
      })
    ).transitions;

    expect(transition?.stepInputs?.[0]?.picks?.every((pick) => pick.issued === null)).toBe(true);
    expect(creator.openOrigins).toHaveBeenCalled();
  });

  it('untilClosed=false — открытые задачи шага не читаются', async () => {
    const { service, creator } = harness({
      steps: [step({ untilClosed: false })],
      origins: [{ taskId: 'open-1', name: 'Задание → АР', valueKey: DEPT_1 }],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.picks?.[0]?.issued).toBeNull();
    expect(creator.openOrigins).not.toHaveBeenCalled();
  });
});

describe('StepInputs — какие шаги попадают в окно (#436)', () => {
  it('single без исполнителя и папки из окна — вопросов нет, шаг не попадает', async () => {
    const { service } = harness({ steps: [step({ mode: { kind: 'single' } })] });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toBeUndefined();
  });

  it('single с исполнителем «выбирают в окне» — попадает без галочек', async () => {
    const { service } = harness({
      steps: [step({ mode: { kind: 'single' } })],
      template: template({ assignee: { kind: 'ask' } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toEqual([
      {
        stepId: 'step-1',
        templateName: 'Задание сметчику',
        picks: null,
        assignee: 'required',
        defaultAssignee: null,
        folder: false,
        projectId: 'project-1',
        pickPeople: false,
        rows: false,
        rowDefaults: null,
        form: null,
      },
    ]);
  });

  it('папка из окна — folder и проект исходной записи', async () => {
    const { service } = harness({
      steps: [step({ mode: { kind: 'single' }, place: { kind: 'window_folder' } })],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]).toMatchObject({
      folder: true,
      assignee: null,
      projectId: 'project-1',
    });
  });

  it('папка из окна у записи без проекта — окно её не спрашивает', async () => {
    const { service } = harness({
      source: { projectId: null },
      steps: [step({ mode: { kind: 'single' }, place: { kind: 'window_folder' } })],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toBeUndefined();
  });

  it('у записи без проекта шаг с папкой и исполнителем — без папки', async () => {
    const { service } = harness({
      source: { projectId: null },
      steps: [step({ mode: { kind: 'single' }, place: { kind: 'window_folder' } })],
      template: template({ assignee: { kind: 'ask' } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]).toMatchObject({
      folder: false,
      assignee: 'required',
      projectId: null,
    });
  });

  it('архивный шаблон — шаг пропущен (окно его не спрашивает)', async () => {
    const { service, picks } = harness({
      template: template({ archivedAt: '2026-11-01T00:00:00.000Z' }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toBeUndefined();
    expect(picks.options).not.toHaveBeenCalled();
  });

  it('удалённый шаблон — шаг пропущен', async () => {
    const { service } = harness({ template: null });
    const [transition] = (await decorate(service)).transitions;
    expect(transition?.stepInputs).toBeUndefined();
  });

  it('шаги других видов вопросов не задают', async () => {
    const { service } = harness({
      steps: [
        workflowStepSchema.parse({
          kind: 'set_fields',
          target: { subject: { kind: 'self' } },
          writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
        }),
      ],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toBeUndefined();
  });

  it('несколько шагов — по дескриптору на каждый, порядок шагов сохранён', async () => {
    const { service } = harness({
      steps: [
        step({ id: 'step-1', place: { kind: 'window_folder' } }),
        step({ id: 'step-2', mode: { kind: 'single' }, place: { kind: 'window_folder' } }),
      ],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.map((input) => input.stepId)).toEqual(['step-1', 'step-2']);
  });
});

describe('StepInputs — строки поручений в окне (#463)', () => {
  const rowsStep = () => step({ mode: { kind: 'rows' } });

  it('режим rows: шаг в окне, rows=true, умолчание строки — срок шаблона', async () => {
    const { service, runner } = harness({
      steps: [rowsStep()],
      deadline: '2026-12-01T00:00:00.000Z',
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toEqual([
      {
        stepId: 'step-1',
        templateName: 'Задание сметчику',
        // Строки заменяют галочки: значений источника у режима нет.
        picks: null,
        assignee: null,
        defaultAssignee: null,
        folder: false,
        projectId: 'project-1',
        pickPeople: false,
        rows: true,
        rowDefaults: { deadline: '2026-12-01T00:00:00.000Z' },
        form: null,
      },
    ]);
    // Срок строки — тот же расчёт значений шаблона, что на нажатии.
    expect(runner.values).toHaveBeenCalled();
  });

  it('у остальных режимов строк нет: rows=false, rowDefaults=null', async () => {
    const { service } = harness({
      steps: [step({ place: { kind: 'window_folder' } })],
      deadline: '2026-12-01T00:00:00.000Z',
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]).toMatchObject({ rows: false, rowDefaults: null });
  });
});

describe('StepInputs — действия и пустые кнопки (#436)', () => {
  it('действие с шагом создания задач получает окно', async () => {
    const { service } = harness({ steps: [step({ place: { kind: 'window_folder' } })] });

    const decorated = await decorate(service, {
      transitions: [],
      actions: [{ id: 'act1' } as unknown as WorkflowAction],
    });

    expect(decorated.transitions).toEqual([]);
    expect(decorated.actions[0]?.stepInputs?.[0]?.folder).toBe(true);
  });

  it('кнопок нет — маршрут не читается', async () => {
    const { service, workflows } = harness();

    await expect(
      service.decorate(TX, { kind: 'task', id: 'task-1' }, ACTOR, {
        transitions: [],
        actions: [],
      }),
    ).resolves.toEqual({ transitions: [], actions: [] });
    expect(workflows.load).not.toHaveBeenCalled();
  });
});

describe('StepInputs — исполнитель каждой задачи (#436)', () => {
  const peopleRule = {
    kind: 'people' as const,
    people: { kind: 'record' as const, role: 'creator' as const },
  };
  const person = (id: string) => ({ id, name: `Сотрудник ${id}` });

  it('правило без замены — исполнителя не спрашиваем, шаг в окно не попадает', async () => {
    const { service } = harness({
      steps: [step({ mode: { kind: 'single' } })],
      template: template({ assignee: { ...peopleRule, editable: false } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toBeUndefined();
  });

  it('editable в одиночной задаче — исполнитель по правилу и замена', async () => {
    const { service, targets } = harness({
      people: [USER_1],
      steps: [step({ mode: { kind: 'single' } })],
      template: template({ assignee: { ...peopleRule, editable: true } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]).toMatchObject({
      picks: null,
      assignee: 'editable',
      defaultAssignee: person(USER_1),
    });
    expect(targets.find).toHaveBeenCalledWith('task');
  });

  it('«из записи» — один человек на все задачи, у каждой галочки свой по умолчанию', async () => {
    const { service } = harness({
      people: [USER_1],
      template: template({ assignee: { ...peopleRule, editable: true } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.picks?.map((pick) => pick.assignee)).toEqual([
      person(USER_1),
      person(USER_1),
      person(USER_1),
    ]);
  });

  it('«из записи» без человека — у галочек пусто, окно попросит выбрать', async () => {
    const { service } = harness({
      people: [],
      template: template({ assignee: { ...peopleRule, editable: true } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.picks?.map((pick) => pick.assignee)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('«отмеченный сотрудник» — по умолчанию сам отмеченный', async () => {
    const { service } = harness({
      template: template({ assignee: { kind: 'picked', editable: true } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.picks?.map((pick) => pick.assignee)).toEqual([
      person(DEPT_1),
      person(DEPT_2),
      person(DEPT_3),
    ]);
  });

  it('«руководитель подразделения» — по умолчанию руководитель, без него пусто', async () => {
    const { service, picks } = harness({
      heads: new Map([
        [DEPT_1, USER_1],
        [DEPT_2, 'user-2'],
      ]),
      template: template({ assignee: { kind: 'picked_head', editable: true } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(picks.headsOf).toHaveBeenCalledWith([DEPT_1, DEPT_2, DEPT_3], TX);
    expect(transition?.stepInputs?.[0]?.picks?.map((pick) => pick.assignee)).toEqual([
      person(USER_1),
      person('user-2'),
      null,
    ]);
  });

  it('«выбирают в окне» — исполнителя спрашиваем обязательно, по умолчанию пусто', async () => {
    const { service } = harness({ template: template({ assignee: { kind: 'ask' } }) });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]).toMatchObject({
      assignee: 'required',
      defaultAssignee: null,
    });
    expect(transition?.stepInputs?.[0]?.picks?.map((pick) => pick.assignee)).toEqual([
      null,
      null,
      null,
    ]);
  });
});
