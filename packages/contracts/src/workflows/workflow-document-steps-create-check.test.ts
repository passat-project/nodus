import { describe, expect, it } from 'vitest';

import { checkWorkflowDocument, type WorkflowCheckOptions } from './workflow-document-check.js';
import type {
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowDraftTransition,
} from './workflow-document.schemas.js';
import type { WorkflowTemplateFacts } from './workflow-document-steps-check.js';
import { workflowStepSchema } from './workflow-steps.schemas.js';
import type { WorkflowActorRole, WorkflowTransitionRules } from './workflow.schemas.js';

/** #436: шаг «Создать задачи по шаблону» — проверки публикации. Настройка,
 *  которую исполнитель шага отверг бы на нажатии, — ошибка документа. */

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S5 = '00000000-0000-4000-8000-000000000005';
const TEMPLATE = '00000000-0000-4000-8000-0000000000e1';
const GONE_TEMPLATE = '00000000-0000-4000-8000-0000000000e2';
const PICKED_TEMPLATE = '00000000-0000-4000-8000-0000000000e3';
const ASK_TEMPLATE = '00000000-0000-4000-8000-0000000000e4';
const HEAD_TEMPLATE = '00000000-0000-4000-8000-0000000000e5';
const USER_FIELD = '00000000-0000-4000-8000-0000000000f1';
const NODE_FIELD = '00000000-0000-4000-8000-0000000000f2';
const NUMBER_FIELD = '00000000-0000-4000-8000-0000000000f3';
const SELECT_FIELD = '00000000-0000-4000-8000-0000000000f4';
const DEPARTMENTS = [
  '00000000-0000-4000-8000-0000000000d1',
  '00000000-0000-4000-8000-0000000000d2',
];

const mkStage = (
  id: string,
  name: string,
  systemState: WorkflowDraftStage['systemState'],
  extra: Partial<WorkflowDraftStage> = {},
): WorkflowDraftStage => ({
  id,
  code: null,
  name,
  color: 'neutral',
  systemState,
  outcome: systemState === 'closed' ? 'success' : null,
  resultIssued: false,
  isInitial: false,
  sortOrder: 0,
  ...extra,
});

/** Правила кнопки с шагами: разбор схемой — как приходят шаги из документа. */
const rules = (steps: readonly unknown[] = []): WorkflowTransitionRules => ({
  conditions: [{ kind: 'role_in', roles: ['creator'] as WorkflowActorRole[] }],
  validators: [],
  steps: steps.map((step) => workflowStepSchema.parse(step)),
});

const mkTransition = (
  id: string,
  name: string,
  from: string | null,
  to: string,
  extra: Partial<WorkflowDraftTransition> = {},
): WorkflowDraftTransition => ({
  id,
  code: null,
  name,
  fromStageId: from,
  toStageId: to,
  display: 'button',
  intent: 'action',
  sortOrder: 0,
  rules: rules(),
  form: { enabled: false, sections: [] },
  ...extra,
});

/** Документ: шаги кладём в кнопку «Завершить». */
function document(steps: readonly unknown[]): WorkflowDraftDocument {
  return {
    stages: [
      mkStage(S1, 'Ожидает', 'backlog', { isInitial: true }),
      mkStage(S2, 'В работе', 'active'),
      mkStage(S5, 'Завершена', 'closed', { outcome: 'success' }),
    ],
    transitions: [
      mkTransition('t-start', 'Взять в работу', S1, S2, { display: 'primary' }),
      mkTransition('t-complete', 'Завершить', S2, S5, {
        display: 'primary',
        rules: rules(steps),
      }),
    ],
  };
}

const stepCodes = (doc: WorkflowDraftDocument, opts: WorkflowCheckOptions = {}): string[] =>
  checkWorkflowDocument(doc, opts)
    .map((problem) => problem.code)
    .filter((code) => code.startsWith('step_'));

/** Живой шаблон типа и определения атрибутов области. */
const templateFacts: ReadonlyMap<string, WorkflowTemplateFacts> = new Map([
  [
    TEMPLATE,
    { typeId: '00000000-0000-4000-8000-0000000000a1', archived: false, assigneeKind: null },
  ],
  [
    GONE_TEMPLATE,
    { typeId: '00000000-0000-4000-8000-0000000000a1', archived: true, assigneeKind: null },
  ],
  [
    PICKED_TEMPLATE,
    { typeId: '00000000-0000-4000-8000-0000000000a1', archived: false, assigneeKind: 'picked' },
  ],
  [
    ASK_TEMPLATE,
    { typeId: '00000000-0000-4000-8000-0000000000a1', archived: false, assigneeKind: 'ask' },
  ],
  [
    HEAD_TEMPLATE,
    {
      typeId: '00000000-0000-4000-8000-0000000000a1',
      archived: false,
      assigneeKind: 'picked_head',
    },
  ],
]);
const definitions = [
  { id: USER_FIELD, type: 'user', settings: {} },
  { id: NODE_FIELD, type: 'node', settings: {} },
  { id: NUMBER_FIELD, type: 'number', settings: {} },
  { id: SELECT_FIELD, type: 'enum', settings: { multiple: true } },
] as unknown as NonNullable<WorkflowCheckOptions['definitions']>;

/** Шаг «Создать задачи по шаблону» с настройками по умолчанию. */
const createStep = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'create_tasks',
  id: 'step-1',
  templateId: TEMPLATE,
  place: { kind: 'same_folder' },
  mode: { kind: 'single' },
  ...extra,
});

const codesOf = (step: Record<string, unknown>, opts: WorkflowCheckOptions = {}): string[] =>
  stepCodes(document([step]), {
    category: 'task',
    stepTemplateFacts: templateFacts,
    definitions,
    ...opts,
  });

describe('шаг «Создать задачи по шаблону» — шаблон (#436)', () => {
  it('пустой шаблон — step_empty', () => {
    expect(codesOf(createStep({ templateId: '' }))).toContain('step_empty');
  });

  it('неизвестный шаблон — step_template_unknown', () => {
    expect(codesOf(createStep({ templateId: '00000000-0000-4000-8000-0000000000e9' }))).toContain(
      'step_template_unknown',
    );
  });

  it('архивный шаблон — step_template_unknown', () => {
    expect(codesOf(createStep({ templateId: GONE_TEMPLATE }))).toContain('step_template_unknown');
  });

  it('живой шаблон — без проблем шага', () => {
    expect(codesOf(createStep())).toEqual([]);
  });

  it('без фактов шаблонов проверка пропускается (редактор до справочника)', () => {
    const codes = codesOf(createStep({ templateId: GONE_TEMPLATE }), {
      stepTemplateFacts: undefined,
    });
    expect(codes).toEqual([]);
  });
});

describe('шаг «Создать задачи по шаблону» — место (#436)', () => {
  it('подзадача у письма — step_target_unsupported', () => {
    const codes = codesOf(createStep({ place: { kind: 'subtask' } }), { category: 'letter' });
    expect(codes).toContain('step_target_unsupported');
  });

  it('подзадача у задачи — допустима', () => {
    expect(codesOf(createStep({ place: { kind: 'subtask' } }))).not.toContain(
      'step_target_unsupported',
    );
  });

  it('связанная задача у письма — step_target_unsupported', () => {
    const codes = codesOf(createStep({ place: { kind: 'related', relation: 'relates' } }), {
      category: 'letter',
    });
    expect(codes).toContain('step_target_unsupported');
  });

  it('папка из поля-ссылки на папку — допустима', () => {
    const step = createStep({ place: { kind: 'ref_field', field: `cf.${NODE_FIELD}` } });
    expect(codesOf(step)).not.toContain('step_place_field_not_folder');
  });

  it('папка из поля «Сотрудник» — step_place_field_not_folder', () => {
    const step = createStep({ place: { kind: 'ref_field', field: `cf.${USER_FIELD}` } });
    expect(codesOf(step)).toContain('step_place_field_not_folder');
  });

  it('папка из удалённого поля — step_place_field_not_folder', () => {
    const step = createStep({ place: { kind: 'ref_field', field: `cf.${NODE_FIELD}` } });
    expect(codesOf(step, { definitions: [] })).toContain('step_place_field_not_folder');
  });

  it('без определений атрибутов проверка места пропускается', () => {
    const step = createStep({ place: { kind: 'ref_field', field: `cf.${USER_FIELD}` } });
    expect(codesOf(step, { definitions: undefined })).toEqual([]);
  });
});

describe('шаг «Создать задачи по шаблону» — источник галочек (#436)', () => {
  const perValue = (field: string): Record<string, unknown> =>
    createStep({ mode: { kind: 'per_value', source: { kind: 'field', field: `cf.${field}` } } });

  it('список — галочки берутся из поля', () => {
    expect(codesOf(perValue(SELECT_FIELD))).not.toContain('step_pick_field_invalid');
  });

  it('числовое поле — step_pick_field_invalid', () => {
    expect(codesOf(perValue(NUMBER_FIELD))).toContain('step_pick_field_invalid');
  });

  it('удалённое поле — step_pick_field_invalid', () => {
    expect(codesOf(perValue(USER_FIELD), { definitions: [] })).toContain('step_pick_field_invalid');
  });

  it('подразделения — не поле, проверки нет', () => {
    const step = createStep({ mode: { kind: 'per_value', source: departments() } });
    expect(codesOf(step)).toEqual([]);
  });
});

/** Источник галочек «подразделения»: те, что настройщик перечислил в шаге. */
const departments = (ids: readonly string[] = DEPARTMENTS): Record<string, unknown> => ({
  kind: 'departments',
  ids: [...ids],
});

/** Шаг внутри «для каждой записи»: его хозяин — запись цикла, окно у такого
 *  шага не спрашивается вовсе. */
const nestedIn = (step: Record<string, unknown>): Record<string, unknown> => ({
  kind: 'for_each',
  target: { subject: { kind: 'subtasks' } },
  steps: [step],
});

describe('шаг «Создать задачи по шаблону» — вложенный шаг (#436)', () => {
  const perValue = { kind: 'per_value', source: departments() };

  it('галочки «по каждому» у вложенного — step_input_nested', () => {
    expect(codesOf(nestedIn(createStep({ mode: perValue })))).toContain('step_input_nested');
  });

  it('папка из окна у вложенного — step_input_nested', () => {
    expect(codesOf(nestedIn(createStep({ place: { kind: 'window_folder' } })))).toContain(
      'step_input_nested',
    );
  });

  it('исполнитель «выбирают в окне» у вложенного — step_input_nested', () => {
    expect(codesOf(nestedIn(createStep({ templateId: ASK_TEMPLATE })))).toContain(
      'step_input_nested',
    );
  });

  it('вложенный шаг без вопросов окна — допустим', () => {
    expect(codesOf(nestedIn(createStep()))).toEqual([]);
  });

  it('тот же шаг верхнего уровня — окно допустимо', () => {
    expect(codesOf(createStep({ place: { kind: 'window_folder' } }))).toEqual([]);
    expect(codesOf(createStep({ templateId: ASK_TEMPLATE }))).toEqual([]);
  });
});

describe('шаг «Создать задачи по шаблону» — исполнитель «отмеченный сотрудник» (#436)', () => {
  const picked = (field?: string): Record<string, unknown> =>
    createStep({
      templateId: PICKED_TEMPLATE,
      mode: {
        kind: 'per_value',
        source: field ? { kind: 'field', field: `cf.${field}` } : departments(),
      },
    });

  it('галочки из подразделений — step_picked_not_people', () => {
    expect(codesOf(picked())).toContain('step_picked_not_people');
  });

  it('галочки из поля «Сотрудник» — допустимо', () => {
    expect(codesOf(picked(USER_FIELD))).not.toContain('step_picked_not_people');
  });

  it('галочки из списка — step_picked_not_people', () => {
    expect(codesOf(picked(SELECT_FIELD))).toContain('step_picked_not_people');
  });

  it('удалённое поле — только step_pick_field_invalid', () => {
    const codes = codesOf(picked(USER_FIELD), { definitions: [] });
    expect(codes).toContain('step_pick_field_invalid');
    expect(codes).not.toContain('step_picked_not_people');
  });

  it('одиночная задача — отмеченного значения нет, step_picked_not_people', () => {
    const codes = codesOf(createStep({ templateId: PICKED_TEMPLATE, mode: { kind: 'single' } }));
    expect(codes).toContain('step_picked_not_people');
  });
});

describe('шаг «Создать задачи по шаблону» — исполнитель «руководитель подразделения» (#436)', () => {
  const head = (mode: Record<string, unknown>): Record<string, unknown> =>
    createStep({ templateId: HEAD_TEMPLATE, mode });

  it('галочки из подразделений — допустимо', () => {
    expect(codesOf(head({ kind: 'per_value', source: departments() }))).not.toContain(
      'step_picked_not_departments',
    );
  });

  it('галочки из поля «Сотрудник» — step_picked_not_departments', () => {
    const step = head({
      kind: 'per_value',
      source: { kind: 'field', field: `cf.${USER_FIELD}` },
    });
    expect(codesOf(step)).toContain('step_picked_not_departments');
  });

  it('галочки из списка — step_picked_not_departments', () => {
    const step = head({
      kind: 'per_value',
      source: { kind: 'field', field: `cf.${SELECT_FIELD}` },
    });
    expect(codesOf(step)).toContain('step_picked_not_departments');
  });

  it('одиночная задача — руководителя отмеченного нет, step_picked_not_departments', () => {
    expect(codesOf(head({ kind: 'single' }))).toContain('step_picked_not_departments');
  });
});
