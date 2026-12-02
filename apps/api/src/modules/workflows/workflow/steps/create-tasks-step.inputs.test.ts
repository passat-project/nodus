/* eslint-disable nodus-internal/max-lines-warn -- ввод окна шага создания задач (#463): галочки × строки × форма — один сценарий нажатия */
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

/** Ввод окна шага «Создать задачи по шаблону» (#463): галочки-сотрудники
 *  (источник `employees`), строки поручений (`rows`), форма создания в окне,
 *  описание шаблона и конфиденциальность источника — продолжение набора
 *  `create-tasks-step.test.ts`. */

type CreateTasksStep = Extract<CatalogStep, { kind: 'create_tasks' }>;

const TX = { tx: true } as never;
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const ACTOR = '00000000-0000-4000-8000-0000000000d1';
/** Подразделения шага — галочки «кому направить задание». */
const DEPT_1 = '00000000-0000-4000-8000-0000000000e1';
const DEPT_2 = '00000000-0000-4000-8000-0000000000e2';
/** Сотрудники: отмеченные галочки, участники формы и исполнители из окна. */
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

/** Форма создания типа шаблона (`effectiveCreationForm`): слоты окна; слот с
 *  пресетом скрыт и заполняется сервером — править его нельзя (#463). */
const creationForm = (slots: readonly { key: string; preset?: unknown }[]) =>
  ({
    fields: slots.map((slot) => ({
      key: slot.key,
      label: null,
      required: false,
      preset: slot.preset ?? null,
    })),
    chips: [],
  }) as never;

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
    pickOptions: vi.fn(async () => new Map<string, string>()),
    text: vi.fn(async () => 'Проверить смету'),
    fields: vi.fn(async () => ({})),
    people: vi.fn(async () => null),
    heads: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, `head:${id}`]))),
    refNode: vi.fn(async () => null),
    // Слоты формы создания типа шаблона: ключи тестов — редактируемые.
    creationForm: vi.fn(async () => creationForm([{ key: 'cf.a' }, { key: 'cf.b' }])),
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

describe('runCreateTasks — галочки-сотрудники (#463)', () => {
  const employees = step({ mode: { kind: 'per_value', source: { kind: 'employees' } } });
  const picked = { kind: 'picked' as const, editable: false };
  /** Источник `employees`: списка нет — варианты приходят проверкой значений. */
  const withPicks = (labels: ReadonlyMap<string, string>) =>
    harness(
      { pickOptions: vi.fn(async () => labels) },
      { template: template({ assignee: picked }) },
    );

  it('два отмеченных сотрудника — две задачи, исполнитель — свой отмеченный', async () => {
    const { deps, creator } = withPicks(
      new Map([
        [USER_1, 'Иванов'],
        [USER_2, 'Петров'],
      ]),
    );

    const created = await runCreateTasks(TX, employees, { picks: [USER_1, USER_2] }, deps);

    expect(created).toHaveLength(2);
    expect(createdInput(creator, 0)).toMatchObject({
      title: 'Проверить смету → Иванов',
      assigneeId: USER_1,
    });
    expect(createdInput(creator, 1)).toMatchObject({
      title: 'Проверить смету → Петров',
      assigneeId: USER_2,
    });
    // Проверяются сами присланные значения — полного списка у окна нет.
    expect(deps.pickOptions).toHaveBeenCalledWith({ kind: 'employees' }, [USER_1, USER_2]);
  });

  it('уволенный/неизвестный id — step_input_missing, ничего не создано', async () => {
    const { deps, creator } = withPicks(new Map([[USER_1, 'Иванов']]));

    await expect(
      runCreateTasks(TX, employees, { picks: [USER_1, USER_2] }, deps),
    ).rejects.toMatchObject({ details: { reason: 'step_input_missing' } });
    expect(creator.create).not.toHaveBeenCalled();
  });
});

describe('runCreateTasks — форма создания в окне (#463)', () => {
  const formStep = () => step({ form: true });
  const askTemplate = { template: template({ assignee: { kind: 'ask' as const } }) };

  it('ввод формы перекрывает шаблон: название, описание, исполнитель, участники, срок', async () => {
    // Исполнитель формы — действующий сотрудник (проверка присланных значений).
    const { deps, creator } = harness(
      { pickOptions: vi.fn(async () => new Map([[USER_1, 'Иванов']])) },
      askTemplate,
    );

    await runCreateTasks(
      TX,
      formStep(),
      {
        task: {
          title: 'Поручение по письму',
          description: 'Текст резолюции',
          assigneeId: USER_1,
          coexecutorIds: [USER_2],
          observerIds: [USER_3],
          deadline: '2026-12-01T00:00:00.000Z',
          priority: 'high',
        },
      },
      deps,
    );

    expect(createdInput(creator)).toMatchObject({
      title: 'Поручение по письму',
      description: 'Текст резолюции',
      // Форма и есть разрешение на замену исполнителя — `editable` не нужен.
      assigneeId: USER_1,
      coexecutorIds: [USER_2],
      observerIds: [USER_3],
      deadline: '2026-12-01T00:00:00.000Z',
      priority: 'high',
      // Обязательность проверяет та же политика, что `POST /tasks`.
    });
  });

  it('поля формы ложатся поверх полей шаблона, незаполненные — остаются шаблонными', async () => {
    const { deps, creator } = harness({
      fields: vi.fn(async () => ({
        deadline: '2026-11-20T00:00:00.000Z',
        priority: 'low' as const,
        customFields: { a: 1, b: 2 },
      })),
    });

    await runCreateTasks(TX, formStep(), { task: { customFields: { b: 3 } } }, deps);

    expect(createdInput(creator)).toMatchObject({
      deadline: '2026-11-20T00:00:00.000Z',
      priority: 'low',
      customFields: { a: 1, b: 3 },
    });
  });

  it('шаг без form — ввод task игнорируется (подделанный ввод не доверяем)', async () => {
    const { deps, creator } = harness();

    await runCreateTasks(
      TX,
      step(),
      { task: { title: 'Подделка', description: 'Текст', assigneeId: USER_1 } },
      deps,
    );

    const created = createdInput(creator);
    expect(created.title).toBe('Проверить смету');
    expect(created.assigneeId).toBeNull();
    expect(created.description).toBeUndefined();
  });

  it('«по каждому» — форма не применяется: она только у одной задачи', async () => {
    const { deps, creator } = harness({
      pickOptions: vi.fn(async () => new Map([[DEPT_1, 'АР']])),
    });

    await runCreateTasks(
      TX,
      step({ mode: perValue, form: true }),
      { picks: [DEPT_1], task: { title: 'Подделка' } },
      deps,
    );

    expect(createdInput(creator).title).toBe('Проверить смету → АР');
  });

  it('customFields — только редактируемые слоты формы создания типа (#463)', async () => {
    const { deps, creator } = harness({
      creationForm: vi.fn(async () =>
        creationForm([
          { key: 'cf.a' },
          // Слот скрыт пресетом: значение задаёт тип, правка нажавшего — нет.
          { key: 'cf.b', preset: 'из типа' },
        ]),
      ),
    });

    await runCreateTasks(
      TX,
      formStep(),
      { task: { customFields: { a: 'правка', b: 'подделка', c: 'чужой форме' } } },
      deps,
    );

    // Остаётся только редактируемый слот: пресет типа и чужие атрибуты — прочь.
    expect(createdInput(creator).customFields).toEqual({ a: 'правка' });
    expect(deps.creationForm).toHaveBeenCalledTimes(1);
  });

  it('исполнитель формы — только действующий сотрудник (#463)', async () => {
    const { deps, creator } = harness(
      { pickOptions: vi.fn(async () => new Map<string, string>()) },
      askTemplate,
    );

    await expect(
      runCreateTasks(TX, formStep(), { task: { assigneeId: USER_1 } }, deps),
    ).rejects.toMatchObject({ details: { reason: 'step_input_missing' } });
    expect(deps.pickOptions).toHaveBeenCalledWith({ kind: 'employees' }, [USER_1]);
    expect(creator.create).not.toHaveBeenCalled();
  });
});

describe('runCreateTasks — строки поручений (#463)', () => {
  const rowsStep = () => step({ mode: { kind: 'rows' } });
  const ask = { template: template({ assignee: { kind: 'ask' as const } }) };
  /** Действующие сотрудники строк: проверка присланных значений, срок шаблона. */
  const active = (ids: string[]) =>
    harness(
      {
        pickOptions: vi.fn(async () => new Map(ids.map((id) => [id, `Сотрудник ${id}`]))),
        fields: vi.fn(async () => ({ deadline: '2026-11-20T00:00:00.000Z' })),
      },
      ask,
    );

  it('две строки — две задачи: названия и исполнители строк, срок строки поверх шаблона', async () => {
    const { deps, creator } = active([USER_1, USER_2]);

    const created = await runCreateTasks(
      TX,
      rowsStep(),
      {
        rows: [
          { title: 'Смета АР', assigneeId: USER_1, deadline: '2026-12-01T00:00:00.000Z' },
          { title: 'Смета КЖ', assigneeId: USER_2 },
        ],
      },
      deps,
    );

    expect(created).toHaveLength(2);
    // Название — ровно строка окна: подписи « → имя» у строк нет.
    expect(createdInput(creator, 0).title).toBe('Смета АР');
    expect(createdInput(creator, 0)).toMatchObject({
      assigneeId: USER_1,
      deadline: '2026-12-01T00:00:00.000Z',
      origin: { valueKey: null },
    });
    expect(createdInput(creator, 1).title).toBe('Смета КЖ');
    expect(createdInput(creator, 1)).toMatchObject({
      assigneeId: USER_2,
      // Срок шаблона — если строка своего не задала.
      deadline: '2026-11-20T00:00:00.000Z',
    });
    // Исполнители строк проверены как действующие сотрудники.
    expect(deps.pickOptions).toHaveBeenCalledWith({ kind: 'employees' }, [USER_1, USER_2]);
  });

  it('строк нет — step_input_missing, ничего не создано', async () => {
    const { deps, creator } = active([USER_1]);

    await expect(runCreateTasks(TX, rowsStep(), undefined, deps)).rejects.toMatchObject({
      details: { reason: 'step_input_missing' },
    });
    await expect(runCreateTasks(TX, rowsStep(), { rows: [] }, deps)).rejects.toMatchObject({
      details: { reason: 'step_input_missing' },
    });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('уволенный исполнитель строки — step_input_missing, ничего не создано', async () => {
    // USER_2 проверка действующих не вернула: уволен или неизвестен.
    const { deps, creator } = active([USER_1]);

    await expect(
      runCreateTasks(
        TX,
        rowsStep(),
        {
          rows: [
            { title: 'Смета АР', assigneeId: USER_1 },
            { title: 'Смета КЖ', assigneeId: USER_2 },
          ],
        },
        deps,
      ),
    ).rejects.toMatchObject({ details: { reason: 'step_input_missing' } });
    expect(creator.create).not.toHaveBeenCalled();
  });

  it('защита от повтора к строкам не применяется', async () => {
    const { deps, creator } = active([USER_1]);
    creator.openOrigins.mockResolvedValue([{ taskId: 'open-1', name: 'Смета АР', valueKey: null }]);

    const created = await runCreateTasks(
      TX,
      rowsStep(),
      { rows: [{ title: 'Смета АР', assigneeId: USER_1 }] },
      deps,
    );

    expect(created).toHaveLength(1);
    expect(creator.openOrigins).not.toHaveBeenCalled();
  });
});

describe('runCreateTasks — конфиденциальность источника (#463)', () => {
  it('конфиденциальный источник — задача создаётся конфиденциальной', async () => {
    const { deps, creator } = harness({ source: source({ confidential: true }) });

    await runCreateTasks(TX, step(), undefined, deps);

    expect(createdInput(creator).confidential).toBe(true);
  });

  it('обычный источник — флаг не поднимается', async () => {
    const { deps, creator } = harness();

    await runCreateTasks(TX, step(), undefined, deps);

    expect(createdInput(creator).confidential).toBe(false);
  });
});

describe('runCreateTasks — описание шаблона (#463)', () => {
  /** Описание-формула шаблона: литерал «текст резолюции» записи-источника. */
  const DESCRIPTION = { kind: 'literal', value: 'Текст резолюции' } as const;
  /** Текст формул: описание возвращает свой литерал, название — шаблонное. */
  const texts = (description: string) =>
    vi.fn(async (formula: TaskTemplate['title']) =>
      formula.kind === 'literal' && formula.value === 'Текст резолюции'
        ? description
        : 'Проверить смету',
    );

  it('шаблон с описанием-формулой: задача получает посчитанный текст', async () => {
    const { deps, creator } = harness(
      { text: texts('Текст резолюции') },
      { template: template({ description: DESCRIPTION }) },
    );

    await runCreateTasks(TX, step(), undefined, deps);

    expect(createdInput(creator).title).toBe('Проверить смету');
    expect(createdInput(creator).description).toBe('Текст резолюции');
  });

  it('без описания в шаблоне — задача создаётся как раньше', async () => {
    const { deps, creator } = harness();

    await runCreateTasks(TX, step(), undefined, deps);

    expect(createdInput(creator).description).toBeUndefined();
  });

  it('пустой текст формулы — описания нет', async () => {
    const { deps, creator } = harness(
      { text: texts('') },
      { template: template({ description: DESCRIPTION }) },
    );

    await runCreateTasks(TX, step(), undefined, deps);

    expect(createdInput(creator).description).toBeUndefined();
  });

  it('длинный текст обрезается до 5000 знаков', async () => {
    const { deps, creator } = harness(
      { text: texts('я'.repeat(6000)) },
      { template: template({ description: DESCRIPTION }) },
    );

    await runCreateTasks(TX, step(), undefined, deps);

    expect(createdInput(creator).description).toHaveLength(5000);
  });

  it('форма окна перекрывает описание шаблона', async () => {
    const { deps, creator } = harness(
      { text: texts('Текст резолюции') },
      { template: template({ description: DESCRIPTION }) },
    );

    await runCreateTasks(
      TX,
      step({ form: true }),
      { task: { description: 'Своё описание из окна' } },
      deps,
    );

    expect(createdInput(creator).description).toBe('Своё описание из окна');
  });
});
