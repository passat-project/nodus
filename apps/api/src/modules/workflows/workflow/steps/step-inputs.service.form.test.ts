import { describe, expect, it, vi } from 'vitest';
import {
  effectiveCreationForm,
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

/** Окно дозаполнения шагов (#463): галочки-сотрудники (источник `employees`)
 *  и форма создания типа в окне — продолжение набора `step-inputs.service.test.ts`. */

const TX = { tx: true } as never;
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const TYPE_ID = '00000000-0000-4000-8000-0000000000a1';
const ACTOR: WorkflowActor = { id: 'bob', permissions: [] };
const DEPT_1 = '00000000-0000-4000-8000-0000000000e1';
const USER_1 = '00000000-0000-4000-8000-0000000000f1';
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
    mode: { kind: 'per_value', source: { kind: 'departments', ids: [DEPT_1] } },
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
    type?: ProcessType | null;
    values?: {
      title: string;
      description?: string;
      deadline: string | null;
      customFields: Record<string, unknown>;
    };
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
      return opts.options ?? [{ value: DEPT_1, label: 'АР' }];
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
    typeById: vi.fn(async () => (opts.type === undefined ? TYPE : opts.type)),
  };
  const values = opts.values ?? { title: 'Проверить смету', deadline: null, customFields: {} };
  // Тот же расчёт значений шаблона, что на нажатии: формулы названия и
  // описания, поля шаблона.
  const runner = {
    // Литерал формулы — название задачи; остальные формулы — описание (#463).
    text: vi.fn(async (_tx: unknown, text: { formula: TaskTemplate['title'] }) =>
      text.formula.kind === 'literal' ? values.title : (values.description ?? ''),
    ),
    values: vi.fn(async () => ({
      ...(values.deadline ? { deadline: values.deadline } : {}),
      customFields: values.customFields,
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
  return { service, picks, catalog, runner };
}

const decorate = (service: StepInputs) =>
  service.decorate(TX, { kind: 'task', id: 'task-1' }, ACTOR, {
    transitions: [button],
    actions: [] as WorkflowAction[],
  });

describe('StepInputs — галочки-сотрудники (#463)', () => {
  const employeesStep = () => step({ mode: { kind: 'per_value', source: { kind: 'employees' } } });

  it('окно выбирает людей само: pickPeople, готового списка нет, шаг в окне', async () => {
    const { service, picks } = harness({
      steps: [employeesStep()],
      template: template({ assignee: { kind: 'picked', editable: false } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toEqual([
      {
        stepId: 'step-1',
        templateName: 'Задание сметчику',
        // Пустой список, а не null: окно показывает выбор людей.
        picks: [],
        assignee: null,
        defaultAssignee: null,
        folder: false,
        projectId: 'project-1',
        pickPeople: true,
        rows: false,
        rowDefaults: null,
        form: null,
      },
    ]);
    expect(picks.options).toHaveBeenCalledWith(TX, expect.anything(), { kind: 'employees' }, ACTOR);
  });

  it('источник поля — не выбор людей: pickPeople выключен', async () => {
    const { service } = harness({
      template: template({ assignee: { kind: 'picked', editable: false } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.pickPeople).toBe(false);
  });
});

describe('StepInputs — форма создания в окне (#463)', () => {
  const formStep = () => step({ mode: { kind: 'single' }, form: true });

  it('дескриптор несёт форму типа и значения шаблона по записи-источнику', async () => {
    const { service, catalog, runner } = harness({
      steps: [formStep()],
      template: template({ assignee: { kind: 'ask' } }),
      values: {
        title: 'Поручение по письму',
        deadline: '2026-12-01T00:00:00.000Z',
        customFields: {},
      },
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]).toMatchObject({
      stepId: 'step-1',
      form: {
        typeId: TYPE_ID,
        creation: effectiveCreationForm(CREATION, 'task'),
        defaults: { title: 'Поручение по письму', deadline: '2026-12-01T00:00:00.000Z' },
      },
    });
    expect(catalog.typeById).toHaveBeenCalledWith(TYPE_ID);
    // Значения шаблона считает тот же расчёт, что на нажатии.
    expect(runner.text).toHaveBeenCalledWith(
      TX,
      { kind: 'formula', formula: { kind: 'literal', value: 'Проверить смету' } },
      'step-1',
      'create_tasks',
      { host: { kind: 'task', id: 'task-1' }, actor: ACTOR },
      5000,
    );
    expect(runner.values).toHaveBeenCalled();
  });

  it('шаг с формой попадает в окно, даже когда других вопросов нет', async () => {
    const { service } = harness({ steps: [formStep()] });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.form).not.toBeNull();
  });

  it('описание шаблона — значение формы по умолчанию', async () => {
    const { service } = harness({
      steps: [formStep()],
      template: template({
        description: {
          kind: 'system',
          source: { kind: 'self' },
          entity: 'letter',
          key: 'resolution',
        },
      }),
      values: {
        title: 'Поручение по письму',
        description: 'Текст резолюции',
        deadline: null,
        customFields: {},
      },
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.form?.defaults).toMatchObject({
      title: 'Поручение по письму',
      description: 'Текст резолюции',
    });
  });

  it('исполнитель по правилу шаблона — значение формы по умолчанию', async () => {
    const { service } = harness({
      steps: [formStep()],
      people: [USER_1],
      template: template({
        assignee: {
          kind: 'people',
          people: { kind: 'record', role: 'creator' },
          editable: false,
        },
      }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.form?.defaults.assigneeId).toBe(USER_1);
  });

  it('архивный тип шаблона — формы нет, шаг без других вопросов не попадает', async () => {
    const { service } = harness({
      steps: [formStep()],
      type: { ...TYPE, archivedAt: '2026-11-01T00:00:00.000Z' } as ProcessType,
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toBeUndefined();
  });

  it('у шага без form формы в окне нет', async () => {
    const { service } = harness({
      steps: [step({ mode: { kind: 'single' }, place: { kind: 'window_folder' } })],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]?.form).toBeNull();
  });
});
