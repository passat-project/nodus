import { describe, expect, it } from 'vitest';

import type { ConditionPredicate } from './condition-query.js';
import { checkWorkflowDocument } from './workflow-document-check.js';
import type {
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowDraftTransition,
} from './workflow-document.schemas.js';
import type { WorkflowProblem } from './workflow-document.schemas.js';
import type { WorkflowRule } from './workflow-rules.schemas.js';
import type { WorkflowStep } from './workflow-steps.schemas.js';
import type { WorkflowActorRole, WorkflowTransitionRules } from './workflow.schemas.js';

/** #448: правила процесса — событие → условия → шаги. Проверки публикации
 *  идут общей грамматикой документа (ошибки блокируют публикацию,
 *  предупреждения — нет). */

const FIELD = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';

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

const rules = (...list: WorkflowActorRole[]): WorkflowTransitionRules => ({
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
  rules: rules('assignee'),
  form: { enabled: false, sections: [] },
  ...extra,
});

const message: WorkflowStep = {
  kind: 'post_message',
  to: 'record_chat',
  text: { kind: 'text', text: 'Запись создана' },
  condition: null,
};

const mkRule = (id: string, extra: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id,
  name: `Правило ${id}`,
  enabled: true,
  ownerId: OWNER,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [message],
  onAutomation: false,
  ...extra,
});

/** Условие правила — общая выборка по самой записи с предикатами. */
const selfQuery = (...where: ConditionPredicate[]): WorkflowRule['conditions'][number] => ({
  kind: 'records',
  query: { subject: { kind: 'self' }, where, quantifier: 'all' },
});

function baseDocument(rulesOfDoc: WorkflowRule[]): WorkflowDraftDocument {
  return {
    stages: [
      mkStage('s1', 'Ожидает', 'backlog', { isInitial: true }),
      mkStage('s2', 'В работе', 'active'),
      mkStage('s5', 'Завершена', 'closed', { outcome: 'success' }),
    ],
    transitions: [
      mkTransition('t1', 'Взять', 's1', 's2'),
      mkTransition('t2', 'Завершить', 's2', 's5'),
    ],
    rules: rulesOfDoc,
  };
}

function problemsOf(
  doc: WorkflowDraftDocument,
  category: 'task' | 'letter' = 'task',
  activeUserIds?: ReadonlySet<string>,
) {
  return checkWorkflowDocument(doc, {
    category,
    customFields: { active: new Set([FIELD]) },
    definitions: [],
    ...(activeUserIds ? { activeUserIds } : {}),
  });
}

function codes(problems: readonly WorkflowProblem[], code: WorkflowProblem['code']) {
  return problems.filter((problem) => problem.code === code);
}

describe('проверки правил процесса (#448)', () => {
  it('корректное правило не даёт проблем своего раздела', () => {
    const problems = problemsOf(baseDocument([mkRule('r1')]));
    expect(problems.filter((problem) => problem.ruleId !== undefined)).toEqual([]);
  });

  it('правило без шагов — ошибка с ссылкой на правило', () => {
    const problems = problemsOf(baseDocument([mkRule('r1', { steps: [] })]));
    const found = codes(problems, 'rule_steps_empty');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'error', ruleId: 'r1' });
  });

  it('событие проекта в маршруте задачи — ошибка категории', () => {
    const problems = problemsOf(
      baseDocument([mkRule('r1', { event: { kind: 'node_created', kindId: FIELD } })]),
    );
    expect(codes(problems, 'rule_event_not_in_category')).toHaveLength(1);
  });

  it('событие «статус достигнут» требует живой статус документа', () => {
    const unknown = problemsOf(
      baseDocument([mkRule('r1', { event: { kind: 'stage_reached', stageId: 's3' } })]),
    );
    expect(codes(unknown, 'rule_stage_unknown')).toHaveLength(1);
    const known = problemsOf(
      baseDocument([mkRule('r1', { event: { kind: 'stage_reached', stageId: 's2' } })]),
    );
    expect(codes(known, 'rule_stage_unknown')).toHaveLength(0);
  });

  it('событие «поле изменилось» требует живого атрибута', () => {
    const unknown = problemsOf(
      baseDocument([
        mkRule('r1', { event: { kind: 'field_changed', field: `cf.${FIELD}0` as never } }),
      ]),
    );
    expect(codes(unknown, 'rule_field_unknown')).toHaveLength(1);
    const known = problemsOf(
      baseDocument([mkRule('r1', { event: { kind: 'field_changed', field: `cf.${FIELD}` } })]),
    );
    expect(codes(known, 'rule_field_unknown')).toHaveLength(0);
  });

  it('шаги правила — грамматика действия: ветвление в правиле запрещено', () => {
    const problems = problemsOf(
      baseDocument([
        mkRule('r1', {
          steps: [{ kind: 'route_if', when: 'creator_is_assignee', toStageId: 's2' }],
        }),
      ]),
    );
    const found = codes(problems, 'step_not_for_action');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ ruleId: 'r1', detail: 'Шаг 1.1' });
  });

  it('два включённых правила на одно событие без условий — предупреждение', () => {
    const problems = problemsOf(baseDocument([mkRule('r1'), mkRule('r2')]));
    const found = codes(problems, 'rule_overlap');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', ruleId: 'r2' });
  });

  it('пересечение не предупреждается: разные условия, разные события, выключенное правило', () => {
    const differentConditions = problemsOf(
      baseDocument([
        mkRule('r1', {
          conditions: [selfQuery({ kind: 'field', field: `cf.${FIELD}`, op: 'filled' })],
        }),
        mkRule('r2', {
          conditions: [
            { kind: 'records', query: { subject: { kind: 'self' }, where: [], quantifier: 'all' } },
          ],
        }),
      ]),
    );
    expect(codes(differentConditions, 'rule_overlap')).toHaveLength(0);

    const differentEvents = problemsOf(
      baseDocument([mkRule('r1'), mkRule('r2', { event: { kind: 'result_issued' } })]),
    );
    expect(codes(differentEvents, 'rule_overlap')).toHaveLength(0);

    const disabled = problemsOf(baseDocument([mkRule('r1'), mkRule('r2', { enabled: false })]));
    expect(codes(disabled, 'rule_overlap')).toHaveLength(0);
  });

  it('одинаковые условия двух правил на одно событие — предупреждение', () => {
    const condition = {
      kind: 'records' as const,
      query: { subject: { kind: 'self' as const }, where: [], quantifier: 'all' as const },
    };
    const problems = problemsOf(
      baseDocument([
        mkRule('r1', { conditions: [condition] }),
        mkRule('r2', { conditions: [condition] }),
      ]),
    );
    expect(codes(problems, 'rule_overlap')).toHaveLength(1);
  });

  it('условия одного правила — подмножество другого: тоже пересечение', () => {
    const first = selfQuery({ kind: 'field', field: `cf.${FIELD}`, op: 'filled' });
    const second = selfQuery({ kind: 'type_is', typeId: FIELD });
    const problems = problemsOf(
      baseDocument([
        mkRule('r1', { conditions: [first] }),
        mkRule('r2', { conditions: [first, second] }),
      ]),
    );
    const found = codes(problems, 'rule_overlap');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', ruleId: 'r2' });
  });

  it('правило без условий пересекается с любым: пустой набор — подмножество', () => {
    const problems = problemsOf(
      baseDocument([
        mkRule('r1'),
        mkRule('r2', { conditions: [selfQuery({ kind: 'type_is', typeId: FIELD })] }),
      ]),
    );
    const found = codes(problems, 'rule_overlap');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', ruleId: 'r2' });
  });

  it('формула-условие вне грамматики — ошибка с ссылкой на правило', () => {
    const problems = problemsOf(
      baseDocument([
        mkRule('r1', {
          conditions: [{ kind: 'formula', formula: { kind: 'unknown_node' } as never }],
        }),
      ]),
    );
    const found = codes(problems, 'formula_invalid');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ ruleId: 'r1' });
  });

  it('условие правила — общая выборка: субъект вне категории письма — ошибка', () => {
    const problems = problemsOf(
      baseDocument([
        mkRule('r1', {
          conditions: [
            {
              kind: 'records',
              query: { subject: { kind: 'subtasks' }, where: [], quantifier: 'all' },
            },
          ],
        }),
      ]),
      'letter',
    );
    expect(codes(problems, 'condition_subject_not_in_category')).toHaveLength(1);
  });

  it('владелец правила — живой сотрудник: уволенный владелец — ошибка публикации', () => {
    const live = problemsOf(baseDocument([mkRule('r1')]), 'task', new Set([OWNER]));
    expect(codes(live, 'rule_owner_inactive')).toHaveLength(0);

    const fired = problemsOf(baseDocument([mkRule('r1')]), 'task', new Set<string>());
    const found = codes(fired, 'rule_owner_inactive');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'error', ruleId: 'r1' });
  });

  it('без факта живых сотрудников проверка владельца толерантна', () => {
    const problems = problemsOf(baseDocument([mkRule('r1')]));
    expect(codes(problems, 'rule_owner_inactive')).toHaveLength(0);
  });

  it('включённое правило без владельца — предупреждение, выключенное — нет', () => {
    const enabled = codes(
      problemsOf(baseDocument([mkRule('r1', { ownerId: null })])),
      'rule_owner_missing',
    );
    expect(enabled).toHaveLength(1);
    expect(enabled[0]).toMatchObject({ severity: 'warning', ruleId: 'r1' });

    const disabled = problemsOf(baseDocument([mkRule('r1', { ownerId: null, enabled: false })]));
    expect(codes(disabled, 'rule_owner_missing')).toHaveLength(0);
  });
});
