import { describe, expect, it } from 'vitest';

import {
  workflowDraftDocumentSchema,
  type WorkflowDraftAction,
  type WorkflowDraftDocument,
  type WorkflowDraftStage,
  type WorkflowDraftTransition,
} from './workflow-document.schemas.js';
import { checkWorkflowDocument } from './workflow-document-check.js';
import type { WorkflowActorRole, WorkflowTransitionRules } from './workflow.schemas.js';

/** #633: действия — кнопки без смены статуса. Каркас совпадает с основным
 *  тестом проверки (#430), добавляем только `actions`. */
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

const roles = (...list: WorkflowActorRole[]): WorkflowTransitionRules => ({
  conditions: [{ kind: 'role_in', roles: [...list] }],
  validators: [],
  steps: [],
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
  rules: roles('assignee'),
  form: { enabled: false, sections: [] },
  ...extra,
});

const mkAction = (id: string, name: string, extra: Partial<WorkflowDraftAction> = {}) => ({
  id,
  code: null,
  name,
  stageId: 's2',
  display: 'button' as const,
  sortOrder: 0,
  rules: roles('assignee'),
  form: {
    enabled: true,
    sections: [{ kind: 'comment' as const, label: 'Что уточнить', required: false }],
  },
  ...extra,
});

function baseDocument(actions: WorkflowDraftDocument['actions'] = []): WorkflowDraftDocument {
  return {
    stages: [
      mkStage('s1', 'Ожидает', 'backlog', { isInitial: true }),
      mkStage('s2', 'В работе', 'active'),
      mkStage('s5', 'Завершена', 'closed', { outcome: 'success' }),
    ],
    transitions: [
      mkTransition('t-start', 'Взять в работу', 's1', 's2', { display: 'primary' }),
      mkTransition('t-complete', 'Завершить', 's2', 's5', { display: 'primary' }),
    ],
    actions,
  };
}

const codes = (doc: WorkflowDraftDocument) => checkWorkflowDocument(doc).map((p) => p.code);

describe('действия маршрута (#633)', () => {
  it('действие без окна и без шагов — ошибка публикации', () => {
    const doc = baseDocument([
      mkAction('a-empty', 'Добавить замечание', {
        form: { enabled: false, sections: [] },
      }),
    ]);
    const problem = checkWorkflowDocument(doc).find(
      (p) => p.code === 'action_without_form_and_steps',
    );
    expect(problem?.severity).toBe('error');
    expect(problem?.actionId).toBe('a-empty');
  });

  it('действие с окном проходит', () => {
    const doc = baseDocument([mkAction('a-form', 'Добавить замечание')]);
    const codesOf = codes(doc);
    expect(codesOf).not.toContain('action_without_form_and_steps');
    expect(codesOf).not.toContain('action_window_empty');
  });

  it('окно включено, но разделов нет — ошибка публикации (#633)', () => {
    const doc = baseDocument([
      mkAction('a-blank', 'Запросить уточнение', { form: { enabled: true, sections: [] } }),
    ]);
    const problems = checkWorkflowDocument(doc);
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: 'action_window_empty',
        severity: 'error',
        actionId: 'a-blank',
      }),
    );
    // Пустое окно — не «нет окна и шагов»: одна ошибка, не две.
    expect(problems.map((p) => p.code)).not.toContain('action_without_form_and_steps');
  });

  it('выключенное окно без шагов — прежняя ошибка action_without_form_and_steps', () => {
    const doc = baseDocument([
      mkAction('a-off', 'Запросить уточнение', { form: { enabled: false, sections: [] } }),
    ]);
    expect(codes(doc)).toContain('action_without_form_and_steps');
  });

  it('действие только с шагами проходит', () => {
    const doc = baseDocument([
      mkAction('a-steps', 'Взять номер', {
        form: { enabled: false, sections: [] },
        rules: { ...roles('assignee'), steps: [{ kind: 'assign_number' }] },
      }),
    ]);
    expect(codes(doc)).not.toContain('action_without_form_and_steps');
  });

  it('дубль названия действия в одном статусе — ошибка', () => {
    const doc = baseDocument([
      mkAction('a1', 'Добавить замечание'),
      mkAction('a2', 'добавить замечание'),
    ]);
    expect(codes(doc)).toContain('action_duplicate_name');
  });

  it('одно и то же имя у разных статусов — не дубль', () => {
    const doc = baseDocument([
      mkAction('a1', 'Добавить замечание'),
      mkAction('a2', 'Добавить замечание', { stageId: null }),
    ]);
    expect(codes(doc)).not.toContain('action_duplicate_name');
  });

  it('действие без условий «кто видит» — ошибка no_roles', () => {
    const doc = baseDocument([
      mkAction('a1', 'Замечание', { rules: { conditions: [], validators: [], steps: [] } }),
    ]);
    expect(codes(doc)).toContain('no_roles');
  });

  it('действие «ждёт нажатия» только с правом — предупреждение; служебное — без предупреждения', () => {
    const docAction = baseDocument([
      mkAction('a1', 'Замечание', {
        intent: 'action',
        rules: {
          conditions: [{ kind: 'permission', permission: 'workflow.manage' }],
          validators: [],
          steps: [],
        },
      }),
    ]);
    const problem = checkWorkflowDocument(docAction, { category: 'task' }).find(
      (p) => p.code === 'action_without_visibility',
    );
    expect(problem?.severity).toBe('warning');
    expect(problem?.actionId).toBe('a1');

    const docService = baseDocument([
      mkAction('a2', 'Служебное', {
        rules: {
          conditions: [{ kind: 'permission', permission: 'workflow.manage' }],
          validators: [],
          steps: [],
        },
      }),
    ]);
    expect(
      checkWorkflowDocument(docService, { category: 'task' }).some(
        (p) => p.code === 'action_without_visibility',
      ),
    ).toBe(false);
  });

  it('действия не ломают запрет self_loop: петля-переход по-прежнему ошибка', () => {
    const doc = baseDocument([mkAction('a1', 'Замечание')]);
    doc.transitions.push(mkTransition('t-loop', 'Петля', 's2', 's2'));
    expect(codes(doc)).toContain('self_loop');
  });

  it('действие на статус вне документа — ошибка action_stage_unknown', () => {
    const doc = baseDocument([mkAction('a1', 'Замечание', { stageId: 'missing' })]);
    const problem = checkWorkflowDocument(doc).find((p) => p.code === 'action_stage_unknown');
    expect(problem?.severity).toBe('error');
    expect(problem?.actionId).toBe('a1');
  });

  it('две главные кнопки-действия в одной группе — multiple_primary', () => {
    const doc = baseDocument([
      mkAction('a1', 'Замечание', { display: 'primary' }),
      mkAction('a2', 'Уточнение', { display: 'primary' }),
    ]);
    const problems = checkWorkflowDocument(doc).filter((p) => p.code === 'multiple_primary');
    expect(problems.some((p) => p.actionId === 'a2')).toBe(true);
  });

  it('главное действие в статусе и в «любом» — не конфликт групп', () => {
    const doc = baseDocument([
      mkAction('a1', 'Замечание', { display: 'primary' }),
      mkAction('a2', 'Уточнение', { display: 'primary', stageId: null }),
    ]);
    const problems = checkWorkflowDocument(doc).filter(
      (p) => p.code === 'multiple_primary' && p.actionId !== undefined,
    );
    expect(problems).toEqual([]);
  });

  it('схема черновика: действия валидны, старый документ без них тоже', () => {
    // id в схеме — uuid | new:*: для проверки схемы берём валидные uuid.
    const u = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const stage = (n: number, name: string, state: string, initial = false) => ({
      id: u(n),
      code: null,
      name,
      color: 'neutral',
      systemState: state,
      outcome: null,
      isInitial: initial,
      sortOrder: n,
    });
    const rules = roles('assignee');
    const doc = {
      stages: [stage(1, 'Ожидает', 'backlog', true), stage(2, 'В работе', 'active')],
      transitions: [
        {
          id: u(3),
          code: null,
          name: 'Взять в работу',
          fromStageId: u(1),
          toStageId: u(2),
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules,
          form: { enabled: false, sections: [] },
        },
      ],
      actions: [
        {
          id: u(4),
          code: null,
          name: 'Добавить замечание',
          stageId: u(2),
          display: 'button',
          sortOrder: 0,
          rules,
          form: { enabled: true, sections: [] },
        },
      ],
    };
    expect(() => workflowDraftDocumentSchema.parse(doc)).not.toThrow();
    const legacy = { ...doc, actions: undefined };
    expect(() => workflowDraftDocumentSchema.parse(legacy)).not.toThrow();
  });

  it('окно действия проходит те же проверки, что окно перехода (#740)', () => {
    const doc = baseDocument([
      mkAction('a-dup', 'Дубль разделов', {
        form: {
          enabled: true,
          sections: [
            { kind: 'comment', label: 'Раз', required: false },
            { kind: 'comment', label: 'Два', required: false },
          ],
        },
      }),
      mkAction('a-lock', 'Кривой замок', {
        form: { enabled: true, sections: [], locks: [{ key: 'nope', editors: 'none' }] },
      }),
    ]);
    const problems = checkWorkflowDocument(doc);
    expect(problems).toContainEqual(
      expect.objectContaining({ code: 'form_duplicate_section', actionId: 'a-dup' }),
    );
    expect(problems).toContainEqual(
      expect.objectContaining({ code: 'form_lock_key_invalid', actionId: 'a-lock' }),
    );
  });

  it('удалённый атрибут и кривая формула в окне действия — с actionId (#740)', () => {
    const fieldId = '00000000-0000-4000-8000-0000000000f1';
    const doc = baseDocument([
      mkAction('a-field', 'Поле', {
        form: {
          enabled: true,
          sections: [{ kind: 'fields', fields: [`cf.${fieldId}`] }],
        },
      }),
      mkAction('a-formula', 'Формула', {
        form: {
          enabled: true,
          sections: [
            {
              kind: 'fields',
              fields: [],
              formulas: { description: { kind: 'call', fn: 'abs', args: [] } },
            },
          ],
        },
      }),
    ]);
    const problems = checkWorkflowDocument(doc, {
      category: 'task',
      customFields: { active: new Set<string>() },
    });
    expect(problems).toContainEqual(
      expect.objectContaining({ code: 'custom_field_unknown', actionId: 'a-field' }),
    );
    expect(problems).toContainEqual(
      expect.objectContaining({ code: 'formula_invalid', actionId: 'a-formula' }),
    );
  });
});
