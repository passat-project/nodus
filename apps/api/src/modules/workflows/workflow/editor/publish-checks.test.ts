/* eslint-disable nodus-internal/max-lines-warn -- серверные проверки публикации: ссылки документа, шаги и шаблоны — один набор ожиданий */
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type TaskTemplate, type WorkflowProblem } from '@nodus/contracts';

import type { LoadedWorkflow } from '../workflow.repository.js';
import { checkDocumentForPublish, serverChecksOf } from './publish-checks.js';

/** Серверные проверки публикации: ссылки документа — только свои (#378). */

const WF = '00000000-0000-4000-8000-0000000000f1';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const A1 = '00000000-0000-4000-8000-0000000000a1';
const A2 = '00000000-0000-4000-8000-0000000000a2';

const loaded = (): LoadedWorkflow => ({
  id: WF,
  stages: [
    {
      id: S1,
      code: null,
      name: 'В работе',
      color: 'success',
      sortOrder: 0,
      systemState: 'active',
      outcome: null,
      isInitial: true,
      workflowId: WF,
      archivedAt: null,
      resultIssued: false,
    },
    {
      id: S2,
      code: null,
      name: 'Завершена',
      color: 'info',
      sortOrder: 1,
      systemState: 'closed',
      outcome: 'success',
      isInitial: false,
      workflowId: WF,
      archivedAt: null,
      resultIssued: false,
    },
  ],
  transitions: [],
  actions: [
    {
      id: A1,
      name: 'Запросить уточнение',
      stageId: S1,
      display: 'button',
      sortOrder: 0,
      rules: { conditions: [], validators: [], steps: [] },
      form: { enabled: false, sections: [] },
    },
  ],
});

const document = (partial: Record<string, unknown>) =>
  ({
    stages: [
      {
        id: S1,
        code: null,
        name: 'В работе',
        color: 'success',
        systemState: 'active',
        outcome: null,
        isInitial: true,
        sortOrder: 0,
        resultIssued: false,
      },
      {
        id: S2,
        code: null,
        name: 'Завершена',
        color: 'info',
        systemState: 'closed',
        outcome: 'success',
        isInitial: false,
        sortOrder: 1,
        resultIssued: false,
      },
    ],
    transitions: [],
    ...partial,
  }) as never;

const action = (partial: Record<string, unknown> = {}) => ({
  id: 'new:00000000-0000-4000-8000-0000000000a9',
  code: null,
  name: 'Запросить уточнение',
  stageId: S1,
  display: 'button',
  sortOrder: 0,
  rules: {
    conditions: [{ kind: 'role_in', roles: ['assignee'] }],
    validators: [],
    steps: [],
  },
  form: { enabled: true, sections: [] },
  ...partial,
});

describe('serverChecksOf — действия (#633)', () => {
  it('свои действия и статус документа проходят', () => {
    expect(() => serverChecksOf(loaded(), document({ actions: [action()] }), [])).not.toThrow();
  });

  it('действие ссылается на чужой/неизвестный статус — WORKFLOW_INVALID', () => {
    expect(() =>
      serverChecksOf(loaded(), document({ actions: [action({ stageId: 'other-stage' })] }), []),
    ).toThrow(
      expect.objectContaining({
        code: ErrorCode.WORKFLOW_INVALID,
        message: expect.stringContaining('Action stage'),
      }),
    );
  });

  it('uuid действия чужого маршрута — WORKFLOW_INVALID', () => {
    expect(() => serverChecksOf(loaded(), document({ actions: [action({ id: A2 })] }), [])).toThrow(
      expect.objectContaining({
        code: ErrorCode.WORKFLOW_INVALID,
        message: expect.stringContaining('foreign actions'),
      }),
    );
  });

  it('живое действие своего маршрута по uuid проходит', () => {
    expect(() =>
      serverChecksOf(loaded(), document({ actions: [action({ id: A1 })] }), []),
    ).not.toThrow();
  });
});

/** Шаги (#634): цель «Перевести по кнопке» — живая кнопка маршрута типа. */

const TYPE = '00000000-0000-4000-8000-0000000000c1';
const LIVE_BUTTON = '00000000-0000-4000-8000-0000000000c2';
const GONE_BUTTON = '00000000-0000-4000-8000-0000000000c3';

const publishDeps = () => ({
  registry: { definitions: vi.fn(async () => []) },
  profiles: { filterActiveUserIds: vi.fn(async (): Promise<string[]> => []) },
  types: {
    list: vi.fn(async () => [{ id: TYPE }]),
    workflowIdOf: vi.fn(async () => WF),
  },
  workflows: {
    findStages: vi.fn(async () => []),
    load: vi.fn(async () => ({
      id: WF,
      stages: [],
      transitions: [{ id: LIVE_BUTTON }],
      actions: [],
    })),
  },
  nodeKinds: { nodeKinds: vi.fn(async () => []) },
  templates: { findById: vi.fn(async (): Promise<TaskTemplate | null> => null) },
});

/** Документ с кнопкой-переходом и шагом «перевести по кнопке» типа TYPE
 *  (null — без шагов вовсе). */
const stepDocument = (transitionId: string | null) =>
  document({
    transitions: [
      {
        id: 'new:00000000-0000-4000-8000-0000000000c9',
        code: null,
        name: 'Разрешить',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: {
          conditions: [{ kind: 'role_in', roles: ['assignee'] }],
          validators: [],
          steps:
            transitionId === null
              ? []
              : [
                  {
                    kind: 'transition',
                    condition: null,
                    target: { subject: { kind: 'self' }, where: [] },
                    to: { kind: 'button', typeId: TYPE, transitionId },
                    writes: [],
                    comment: '',
                    runTargetSteps: false,
                  },
                ],
        },
        form: { enabled: false, sections: [] },
      },
    ],
  });

async function publishProblemsOf(transitionId: string): Promise<WorkflowProblem[] | null> {
  const deps = publishDeps();
  try {
    await checkDocumentForPublish(deps as never, {
      document: stepDocument(transitionId),
      category: 'task',
      tx: {} as never,
    });
    return null;
  } catch (error) {
    expect((error as { code: string }).code).toBe(ErrorCode.WORKFLOW_INVALID);
    return (error as { details: { problems: WorkflowProblem[] } }).details.problems;
  }
}

describe('checkDocumentForPublish — шаги (#634)', () => {
  it('шаг на живую кнопку типа публикуется', async () => {
    await expect(publishProblemsOf(LIVE_BUTTON)).resolves.toBeNull();
  });

  it('шаг на несуществующую кнопку — 422 step_transition_unknown', async () => {
    const problems = await publishProblemsOf(GONE_BUTTON);
    expect(problems?.map((problem) => problem.code)).toContain('step_transition_unknown');
  });

  it('без шагов-переводов маршрут типа не читается', async () => {
    const deps = publishDeps();
    await checkDocumentForPublish(deps as never, {
      document: stepDocument(null),
      category: 'task',
      tx: {} as never,
    });
    expect(deps.types.workflowIdOf).not.toHaveBeenCalled();
    expect(deps.workflows.load).not.toHaveBeenCalled();
  });
});

/** Шаблоны задач (#436): шаг «Создать задачи по шаблону» публикуется только
 *  с живым шаблоном — удалённый и архивный ловятся на публикации. */

const TEMPLATE = '00000000-0000-4000-8000-0000000000d1';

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

/** Шаг «Создать задачи по шаблону» с местом и режимом по умолчанию. */
const createTasksStep = (templateId: string) => ({
  kind: 'create_tasks',
  id: 'step-1',
  condition: null,
  templateId,
  place: { kind: 'same_folder' },
  mode: { kind: 'single' },
  untilClosed: true,
});

/** Документ с шагом «Создать задачи по шаблону» (nested — внутри «для каждой
 *  записи», чтобы вложенность тоже читала шаблон). */
const createTasksDocument = (templateId: string, nested = false) =>
  document({
    transitions: [
      {
        id: 'new:00000000-0000-4000-8000-0000000000ca',
        code: null,
        name: 'Создать задания',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: {
          conditions: [{ kind: 'role_in', roles: ['assignee'] }],
          validators: [],
          steps: [
            nested
              ? {
                  kind: 'for_each',
                  target: { subject: { kind: 'subtasks' }, where: [] },
                  steps: [createTasksStep(templateId)],
                }
              : createTasksStep(templateId),
          ],
        },
        form: { enabled: false, sections: [] },
      },
    ],
  });

async function createTasksProblemsOf(
  found: TaskTemplate | null,
  nested = false,
): Promise<WorkflowProblem[] | null> {
  const deps = publishDeps();
  deps.templates.findById.mockResolvedValue(found);
  try {
    await checkDocumentForPublish(deps as never, {
      document: createTasksDocument(TEMPLATE, nested),
      category: 'task',
      tx: {} as never,
    });
    return null;
  } catch (error) {
    expect((error as { code: string }).code).toBe(ErrorCode.WORKFLOW_INVALID);
    return (error as { details: { problems: WorkflowProblem[] } }).details.problems;
  }
}

describe('checkDocumentForPublish — шаблоны задач (#436)', () => {
  it('живой шаблон — шаг публикуется', async () => {
    await expect(createTasksProblemsOf(template())).resolves.toBeNull();
  });

  it('удалённый шаблон — 422 step_template_unknown', async () => {
    const problems = await createTasksProblemsOf(null);
    expect(problems?.map((problem) => problem.code)).toContain('step_template_unknown');
  });

  it('архивный шаблон — 422 step_template_unknown', async () => {
    const problems = await createTasksProblemsOf(
      template({ archivedAt: '2026-11-01T00:00:00.000Z' }),
    );
    expect(problems?.map((problem) => problem.code)).toContain('step_template_unknown');
  });

  it('шаблон вложенного шага тоже проверяется', async () => {
    const problems = await createTasksProblemsOf(null, true);
    expect(problems?.map((problem) => problem.code)).toContain('step_template_unknown');
  });

  it('без шагов «Создать задачи» шаблоны не читаются', async () => {
    const deps = publishDeps();
    await checkDocumentForPublish(deps as never, {
      document: stepDocument(null),
      category: 'task',
      tx: {} as never,
    });
    expect(deps.templates.findById).not.toHaveBeenCalled();
  });
});

/** Владельцы правил (#448): факты живых сотрудников собираются и для правил —
 *  уволенный владелец не публикуется (уведомление об автоотключении уходило
 *  бы в никуда). */

const OWNER = '00000000-0000-4000-8000-0000000000e1';

/** Документ с одним правилом и кнопкой-переходом (иначе документ неполон). */
const ruleDocument = (ownerId: string | null) => {
  const base = stepDocument(null) as { transitions: unknown[] };
  return document({
    transitions: base.transitions,
    rules: [
      {
        id: 'r1',
        name: 'Закрыть прежние',
        enabled: true,
        ownerId,
        event: { kind: 'record_created' },
        conditions: [],
        steps: [
          {
            kind: 'post_message',
            condition: null,
            to: 'record_chat',
            text: { kind: 'text', text: 'Готово' },
          },
        ],
        onAutomation: false,
      },
    ],
  });
};

async function ruleProblemsOf(
  ownerId: string | null,
  activeOwners: readonly string[],
): Promise<WorkflowProblem[] | null> {
  const deps = publishDeps();
  deps.profiles.filterActiveUserIds.mockResolvedValue([...activeOwners]);
  try {
    await checkDocumentForPublish(deps as never, {
      document: ruleDocument(ownerId),
      category: 'task',
      tx: {} as never,
    });
    return null;
  } catch (error) {
    expect((error as { code: string }).code).toBe(ErrorCode.WORKFLOW_INVALID);
    return (error as { details: { problems: WorkflowProblem[] } }).details.problems;
  }
}

describe('checkDocumentForPublish — владельцы правил (#448)', () => {
  it('живой владелец правила публикуется; живые сотрудники спрашиваются по владельцу', async () => {
    await expect(ruleProblemsOf(OWNER, [OWNER])).resolves.toBeNull();
    const deps = publishDeps();
    deps.profiles.filterActiveUserIds.mockResolvedValue([OWNER]);
    await checkDocumentForPublish(deps as never, {
      document: ruleDocument(OWNER),
      category: 'task',
      tx: {} as never,
    });
    expect(deps.profiles.filterActiveUserIds).toHaveBeenCalledWith([OWNER], {});
  });

  it('уволенный владелец правила — 422 rule_owner_inactive', async () => {
    const problems = await ruleProblemsOf(OWNER, []);
    expect(problems?.map((problem) => problem.code)).toContain('rule_owner_inactive');
  });

  it('правило без владельца — предупреждение, публикацию не блокирует', async () => {
    await expect(ruleProblemsOf(null, [])).resolves.toBeNull();
    // Сотрудники не спрашиваются: владельцев правил нет.
    const deps = publishDeps();
    await checkDocumentForPublish(deps as never, {
      document: ruleDocument(null),
      category: 'task',
      tx: {} as never,
    });
    expect(deps.profiles.filterActiveUserIds).not.toHaveBeenCalled();
  });
});
