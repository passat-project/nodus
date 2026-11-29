import { describe, expect, it, vi } from 'vitest';
import {
  workflowStepSchema,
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
const ACTOR: WorkflowActor = { id: 'bob', permissions: [] };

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
  typeId: '00000000-0000-4000-8000-0000000000a1',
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
    mode: { kind: 'per_value', source: { kind: 'departments' } },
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
    options: vi.fn(
      async () =>
        opts.options ?? [
          { value: 'd1', label: 'АР' },
          { value: 'd2', label: 'КЖ' },
          { value: 'd3', label: 'ВК' },
        ],
    ),
  };
  const creator = {
    create: vi.fn(),
    openOrigins: vi.fn(async () => opts.origins ?? []),
  };
  const tasks = {
    visibleForMany: vi.fn(async () => new Set(['open-1'])),
    refs: vi.fn(async () => []),
  };
  const service = new StepInputs(
    conditions as never,
    workflows as never,
    adapters as never,
    templates as never,
    picks as never,
    creator as never,
    tasks as never,
  );
  return { service, workflows, templates, picks, creator, tasks };
}

const decorate = (
  service: StepInputs,
  buttons: { transitions: WorkflowTransition[]; actions: WorkflowAction[] } = {
    transitions: [button],
    actions: [],
  },
) => service.decorate(TX, { kind: 'task', id: 'task-1' }, ACTOR, buttons);

describe('StepInputs — галочки «уже выдано» (#436)', () => {
  it('выданное видимое — с задачей, невидимое — без id и имени, остальное пусто', async () => {
    const { service } = harness({
      origins: [
        { taskId: 'open-1', name: 'Задание → АР', valueKey: 'd1' },
        { taskId: 'open-2', name: 'Задание → КЖ', valueKey: 'd2' },
      ],
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toEqual([
      {
        stepId: 'step-1',
        templateName: 'Задание сметчику',
        picks: [
          { value: 'd1', label: 'АР', issued: { taskId: 'open-1', name: 'Задание → АР' } },
          { value: 'd2', label: 'КЖ', issued: { taskId: null, name: null } },
          { value: 'd3', label: 'ВК', issued: null },
        ],
        assignee: false,
        folder: false,
        projectId: 'project-1',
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
      origins: [{ taskId: 'open-1', name: 'Задание → АР', valueKey: 'd1' }],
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

  it('single с исполнителем из окна — попадает без галочек', async () => {
    const { service } = harness({
      steps: [step({ mode: { kind: 'single' } })],
      template: template({ assignee: { kind: 'window' } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs).toEqual([
      {
        stepId: 'step-1',
        templateName: 'Задание сметчику',
        picks: null,
        assignee: true,
        folder: false,
        projectId: 'project-1',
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
      assignee: false,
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
      template: template({ assignee: { kind: 'window' } }),
    });

    const [transition] = (await decorate(service)).transitions;

    expect(transition?.stepInputs?.[0]).toMatchObject({
      folder: false,
      assignee: true,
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
