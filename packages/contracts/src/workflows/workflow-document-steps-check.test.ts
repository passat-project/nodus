/* eslint-disable nodus-internal/max-lines-warn -- проверки публикации шагов (#634): матрица шагов × категорий и кодов проблем — один набор ожиданий */
import { describe, expect, it } from 'vitest';

import { checkWorkflowDocument, type WorkflowCheckOptions } from './workflow-document-check.js';
import type {
  WorkflowDraftAction,
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowDraftTransition,
} from './workflow-document.schemas.js';
import { workflowStepSchema } from './workflow-steps.schemas.js';
import type { WorkflowActorRole, WorkflowTransitionRules } from './workflow.schemas.js';

/** #634: шаги кнопок — проверки публикации. Настройка, которую движок принял
 *  бы, но не исполнил, — ошибка документа (unified-model §7). */

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S5 = '00000000-0000-4000-8000-000000000005';
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const TRANSITION = '00000000-0000-4000-8000-0000000000b1';
const UNKNOWN_TRANSITION = '00000000-0000-4000-8000-0000000000b2';
const USER = '00000000-0000-4000-8000-0000000000c1';
const FIELD = '00000000-0000-4000-8000-0000000000c2';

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
  conditions: [{ kind: 'role_in', roles: ['assignee'] as WorkflowActorRole[] }],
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

const mkAction = (id: string, name: string, extra: Partial<WorkflowDraftAction> = {}) => ({
  id,
  code: null,
  name,
  stageId: S2,
  display: 'button' as const,
  sortOrder: 0,
  rules: rules(),
  form: {
    enabled: true,
    sections: [{ kind: 'comment' as const, label: 'Что уточнить', required: false }],
  },
  ...extra,
});

/** Документ задачи: шаги кладём в переход и/или действие. */
function document(
  steps: { transition?: readonly unknown[]; action?: readonly unknown[] } = {},
): WorkflowDraftDocument {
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
        rules: rules(steps.transition),
      }),
    ],
    actions: [mkAction('a1', 'Добавить замечание', { rules: rules(steps.action) })],
  };
}

const stepCodes = (doc: WorkflowDraftDocument, opts: WorkflowCheckOptions = {}): string[] =>
  checkWorkflowDocument(doc, opts)
    .map((problem) => problem.code)
    .filter((code) => code.startsWith('step_'));

const target = (subject: unknown) => ({ subject });

describe('шаги кнопок — проверки публикации (#634)', () => {
  it('ветвление route_if у действия — step_not_for_action', () => {
    const codes = stepCodes(
      document({ action: [{ kind: 'route_if', when: 'creator_is_assignee', toStageId: S5 }] }),
      { category: 'task' },
    );
    expect(codes).toContain('step_not_for_action');
  });

  it('set_fields без единой записи полей — step_empty', () => {
    const codes = stepCodes(
      document({
        transition: [{ kind: 'set_fields', target: target({ kind: 'self' }), writes: [] }],
      }),
      { category: 'task' },
    );
    expect(codes).toContain('step_empty');
  });

  it('link_records по папкам проекта — step_target_unsupported', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'link_records',
            target: target({ kind: 'project_folders' }),
            relation: 'relates',
            direction: 'out',
          },
        ],
      }),
      { category: 'task' },
    );
    expect(codes).toContain('step_target_unsupported');
  });

  it('системное поле deadline у письма — step_field_unsupported', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'set_fields',
            target: target({ kind: 'self' }),
            writes: [{ field: 'deadline', value: { kind: 'value', value: null } }],
          },
        ],
      }),
      { category: 'letter' },
    );
    expect(codes).toContain('step_field_unsupported');
  });

  it('перевод по несуществующей кнопке — step_transition_unknown', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'transition',
            target: target({ kind: 'self' }),
            to: { kind: 'button', typeId: TYPE, transitionId: UNKNOWN_TRANSITION },
          },
        ],
      }),
      {
        category: 'task',
        stepTransitionFacts: new Map([[TYPE, new Set([TRANSITION])]]),
      },
    );
    expect(codes).toContain('step_transition_unknown');
  });

  it('перевод по живой кнопке — без проблем', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'transition',
            target: target({ kind: 'self' }),
            to: { kind: 'button', typeId: TYPE, transitionId: TRANSITION },
          },
        ],
      }),
      {
        category: 'task',
        stepTransitionFacts: new Map([[TYPE, new Set([TRANSITION])]]),
      },
    );
    expect(codes).toEqual([]);
  });

  it('приоритет в окне перевода — step_field_unsupported', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'transition',
            target: target({ kind: 'self' }),
            to: { kind: 'button', typeId: TYPE, transitionId: TRANSITION },
            writes: [{ field: 'priority', value: { kind: 'value', value: null } }],
          },
        ],
      }),
      {
        category: 'task',
        stepTransitionFacts: new Map([[TYPE, new Set([TRANSITION])]]),
      },
    );
    expect(codes).toContain('step_field_unsupported');
  });

  it('срок в окне перевода — допустим: окно перевода несёт только срок', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'transition',
            target: target({ kind: 'self' }),
            to: { kind: 'button', typeId: TYPE, transitionId: TRANSITION },
            writes: [{ field: 'deadline', value: { kind: 'value', value: null } }],
          },
        ],
      }),
      {
        category: 'task',
        stepTransitionFacts: new Map([[TYPE, new Set([TRANSITION])]]),
      },
    );
    expect(codes).toEqual([]);
  });

  it('уведомление с пустым текстом — step_empty', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'notify',
            recipients: [{ kind: 'users', userIds: [USER] }],
            text: { kind: 'text', text: '   ' },
          },
        ],
      }),
      { category: 'task' },
    );
    expect(codes).toContain('step_empty');
  });

  it('корректный шаг «Изменить поля» — без проблем', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'set_fields',
            target: target({ kind: 'self' }),
            writes: [{ field: 'priority', value: { kind: 'value', value: null } }],
          },
        ],
      }),
      { category: 'task' },
    );
    expect(codes).toEqual([]);
  });
});

/** Уведомление с источниками людей — люди шага в контексте записи. */
const notify = (recipients: readonly unknown[]) => ({
  kind: 'notify',
  recipients,
  text: { kind: 'text', text: 'Проверьте комплект' },
});

describe('люди шага — категория записи-хозяина (#634)', () => {
  it('письмо: роль задачи (ответственный) — step_people_not_in_category', () => {
    const codes = stepCodes(
      document({ transition: [notify([{ kind: 'record', role: 'assignee' }])] }),
      { category: 'letter' },
    );
    expect(codes).toContain('step_people_not_in_category');
  });

  it('письмо: автор записи — допустим', () => {
    const codes = stepCodes(
      document({ transition: [notify([{ kind: 'record', role: 'creator' }])] }),
      { category: 'letter' },
    );
    expect(codes).not.toContain('step_people_not_in_category');
  });

  it('письмо: руководитель постановщика — step_people_not_in_category', () => {
    const codes = stepCodes(
      document({ transition: [notify([{ kind: 'manager_of', of: 'creator' }])] }),
      { category: 'letter' },
    );
    expect(codes).toContain('step_people_not_in_category');
  });

  it('задача: роль задачи допустима', () => {
    const codes = stepCodes(
      document({ transition: [notify([{ kind: 'record', role: 'assignee' }])] }),
      { category: 'task' },
    );
    expect(codes).not.toContain('step_people_not_in_category');
  });

  it('письмо: вложенный шаг for_each — хозяин задача, роли задачи допустимы', () => {
    const codes = stepCodes(
      document({
        transition: [
          {
            kind: 'for_each',
            target: target({ kind: 'subtasks' }),
            steps: [notify([{ kind: 'record', role: 'assignee' }])],
          },
        ],
      }),
      { category: 'letter' },
    );
    expect(codes).not.toContain('step_people_not_in_category');
  });
});

describe('серийный номер у действия (#634)', () => {
  it('assign_number без fieldId — серия письма, у действия step_not_for_action', () => {
    const codes = stepCodes(document({ action: [{ kind: 'assign_number' }] }), {
      category: 'task',
    });
    expect(codes).toContain('step_not_for_action');
  });

  it('assign_number с fieldId — номер из счётчика в поле, допустим', () => {
    const codes = stepCodes(document({ action: [{ kind: 'assign_number', fieldId: FIELD }] }), {
      category: 'task',
    });
    expect(codes).not.toContain('step_not_for_action');
  });
});

const REF_PROJECT = '00000000-0000-4000-8000-0000000000c3';
const REF_NODE = '00000000-0000-4000-8000-0000000000c4';
const REF_TASK = '00000000-0000-4000-8000-0000000000c5';
const REF_LETTER = '00000000-0000-4000-8000-0000000000c6';

/** Определения полей-ссылок: шаг меняет только задачи и письма. */
const refDefinitions = [
  { id: REF_PROJECT, type: 'project', settings: {} },
  { id: REF_NODE, type: 'node', settings: {} },
  { id: REF_TASK, type: 'task', settings: {} },
  { id: REF_LETTER, type: 'letter', settings: {} },
] as unknown as NonNullable<WorkflowCheckOptions['definitions']>;

describe('поле-ссылка на проект/узел в выборке шага (#634)', () => {
  const codesFor = (field: string): string[] =>
    stepCodes(
      document({
        transition: [
          {
            kind: 'link_records',
            target: target({ kind: 'ref_field', field: `cf.${field}` }),
            relation: 'relates',
            direction: 'out',
          },
        ],
      }),
      { category: 'task', definitions: refDefinitions },
    );

  it('проект — step_target_unsupported: цель шага проекты не меняет', () => {
    expect(codesFor(REF_PROJECT)).toContain('step_target_unsupported');
  });

  it('узел структуры — step_target_unsupported', () => {
    expect(codesFor(REF_NODE)).toContain('step_target_unsupported');
  });

  it('задача — законный субъект выборки шага', () => {
    expect(codesFor(REF_TASK)).not.toContain('step_target_unsupported');
  });
});

describe('вложенные шаги «для каждой записи» — хозяин записи выборки (#634)', () => {
  const nestedCodes = (field: string, steps: readonly unknown[]): string[] =>
    stepCodes(
      document({
        transition: [
          { kind: 'for_each', target: target({ kind: 'ref_field', field: `cf.${field}` }), steps },
        ],
      }),
      { category: 'task', definitions: refDefinitions },
    );

  it('выборка писем: роль задачи у вложенного уведомления — step_people_not_in_category', () => {
    const codes = nestedCodes(REF_LETTER, [notify([{ kind: 'record', role: 'assignee' }])]);
    expect(codes).toContain('step_people_not_in_category');
  });

  it('выборка писем: срок у вложенного «Изменить поля» — step_field_unsupported', () => {
    const codes = nestedCodes(REF_LETTER, [
      {
        kind: 'set_fields',
        target: target({ kind: 'self' }),
        writes: [{ field: 'deadline', value: { kind: 'value', value: null } }],
      },
    ]);
    expect(codes).toContain('step_field_unsupported');
  });

  it('выборка задач: срок у вложенного «Изменить поля» — допустим', () => {
    const codes = nestedCodes(REF_TASK, [
      {
        kind: 'set_fields',
        target: target({ kind: 'self' }),
        writes: [{ field: 'deadline', value: { kind: 'value', value: null } }],
      },
    ]);
    expect(codes).not.toContain('step_field_unsupported');
  });
});
