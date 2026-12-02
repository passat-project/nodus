import { checkWorkflowDocument, workflowRuleSchema, type WorkflowDocument } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { catalogUuid } from './catalog-ids.js';
import { createCatalogRefs, resolveCatalogRefs } from './catalog-refs.js';
import { catalogPostFunctions } from './system-catalog.js';
import { LETTER_CATALOG_PROCESS_TYPES } from './system-catalog-letters.js';
import { parseForm } from '../workflow/transition-form.js';
import { parsePress, parseRules } from '../workflow/transition-rules.js';

/**
 * Каталог писем обязан проходить проверку документа категории `letter`
 * (#55, B7): если ревизия добавит задачную роль, гейт или раздел окна,
 * движок отверг бы заготовку на публикации — тест ловит это до ревью.
 *
 * Документ собирается из данных каталога ТЕМ ЖЕ разбором, что у засева
 * (`parseRules`/`parseForm`/`parsePress` и `workflowRuleSchema`): умолчания
 * шагов, правил и сбора отметок (#434) дозаполняются, как в БД. Ссылки по кодам
 * (`@stage:`/`@transition:`/`@template:`/`@type:`) подменяются на
 * детерминированные id — тот же резолвер, что у `CatalogBootstrap`.
 */
const TEMPLATE_ID = catalogUuid('task.assignment', 'template', 'assignment');
const INCOMING_TYPE_ID = catalogUuid('type', 'letter-incoming');
const stageId = (code: string): string => catalogUuid('stage', code);
const transitionId = (code: string): string => catalogUuid('transition', code);

async function documentOf(
  def: (typeof LETTER_CATALOG_PROCESS_TYPES)[number]['workflow'],
): Promise<WorkflowDocument> {
  const stageIdByCode = new Map(def.stages.map((stage) => [stage.code, stageId(stage.code)]));
  const refs = createCatalogRefs({
    workflowCode: def.code,
    stages: stageIdByCode,
    transitions: new Map(def.transitions.map((item) => [item.code, transitionId(item.code)])),
    templates: new Map([['task.assignment/assignment', TEMPLATE_ID]]),
    types: new Map([['letter-incoming', INCOMING_TYPE_ID]]),
    foreignTransition: async () => null,
  });
  const transitions = [];
  for (const [index, transition] of def.transitions.entries()) {
    transitions.push({
      id: transitionId(transition.code),
      code: transition.code,
      name: transition.name,
      fromStageId: transition.from === null ? null : stageId(transition.from),
      toStageId: stageId(transition.to),
      display: transition.display,
      intent: transition.intent ?? 'action',
      sortOrder: index,
      rules: parseRules(
        await resolveCatalogRefs(
          { ...transition.rules, steps: catalogPostFunctions(transition, stageIdByCode) },
          refs,
        ),
      ),
      form: parseForm(transition.form ?? {}),
      press: parsePress(transition.press ?? null),
    });
  }
  const actions = [];
  for (const [index, action] of (def.actions ?? []).entries()) {
    actions.push({
      id: transitionId(action.code),
      code: action.code,
      name: action.name,
      stageId: action.stage === null ? null : stageId(action.stage),
      display: action.display,
      sortOrder: index,
      rules: parseRules(
        await resolveCatalogRefs(
          { ...(action.rules ?? {}), steps: action.steps ?? action.rules?.steps ?? [] },
          refs,
        ),
      ),
      form: parseForm(action.form ?? {}),
    });
  }
  const rules = [];
  for (const rule of def.rules ?? []) {
    rules.push(
      workflowRuleSchema.parse({
        id: catalogUuid(def.code, 'rule', rule.code),
        name: rule.name,
        ownerId: null,
        event: await resolveCatalogRefs(rule.event, refs),
        conditions: await resolveCatalogRefs(rule.conditions ?? [], refs),
        steps: await resolveCatalogRefs(rule.steps ?? [], refs),
        onAutomation: rule.onAutomation ?? false,
        enabled: rule.enabled ?? true,
      }),
    );
  }
  return {
    stages: def.stages.map((stage, index) => ({
      id: stageId(stage.code),
      code: stage.code,
      name: stage.name,
      color: stage.color,
      systemState: stage.systemState,
      outcome: stage.outcome ?? null,
      isInitial: stage.isInitial ?? false,
      sortOrder: index,
    })),
    transitions,
    actions,
    rules,
  } as WorkflowDocument;
}

describe('каталог писем проходит проверку документа (#55, Р5)', () => {
  for (const { type, workflow } of LETTER_CATALOG_PROCESS_TYPES) {
    it(`${type.name}: ошибок нет, нумерация настроена`, async () => {
      const problems = checkWorkflowDocument(await documentOf(workflow), {
        category: 'letter',
        numberingConfigured: Boolean(type.numbering),
      });
      expect(problems.filter((problem) => problem.severity === 'error')).toEqual([]);
    });
  }

  it('регистрация без серии — ошибка numbering_not_configured', async () => {
    const incoming = LETTER_CATALOG_PROCESS_TYPES[0]!;
    const problems = checkWorkflowDocument(await documentOf(incoming.workflow), {
      category: 'letter',
      numberingConfigured: false,
    });
    expect(problems.map((problem) => problem.code)).toContain('numbering_not_configured');
  });
});

describe('маршрут входящего — резолюция, поручения, ознакомление (#463)', () => {
  const incoming = LETTER_CATALOG_PROCESS_TYPES[0]!;

  it('стадии и кнопки ревизии 3 на месте', () => {
    const stages = incoming.workflow.stages.map((stage) => stage.code);
    expect(stages).toEqual([
      'new',
      'on_resolution',
      'distributing',
      'in_work',
      'awaiting_close',
      'acquainting',
      'closed_answered',
      'closed_no_answer',
      'acquainted',
      'not_registered',
      'registered_by_mistake',
    ]);
    expect(incoming.workflow.transitions.map((item) => item.code)).toEqual([
      'register',
      'close_unregistered',
      'cancel_registration',
      'to_execution',
      'distribute_now',
      'for_acquaintance',
      'assignments_done',
      'no_assignments',
      'return_to_resolver',
      'close_answered',
      'close_no_answer',
      'reopen',
      'close_answered_in_work',
      'close_no_answer_in_work',
      'auto_awaiting',
      'auto_back',
      'acquainted',
    ]);
    expect((incoming.workflow.actions ?? []).map((action) => action.code)).toEqual([
      'add_assignment',
      'add_assignment_in_work',
      'transfer',
      'change_executor',
    ]);
    expect((incoming.workflow.rules ?? []).map((rule) => rule.code)).toEqual([
      'assignment_result_to_chat',
      'all_assignments_done',
      'assignment_reopened',
    ]);
  });

  it('ссылки по кодам разрешаются: шаблон «Поручение», тип и кнопки правил', async () => {
    const document = await documentOf(incoming.workflow);
    const distributeNow = document.transitions.find(
      (transition) => transition.code === 'distribute_now',
    );
    expect(distributeNow!.rules.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'create_tasks', templateId: TEMPLATE_ID }),
      ]),
    );
    // «Расписать сразу» (#463) — строки поручений в окне, а не галочки.
    expect(distributeNow!.rules.steps[1]).toMatchObject({
      kind: 'create_tasks',
      mode: { kind: 'rows' },
      untilClosed: false,
    });
    const allDone = document.rules!.find((rule) => rule.name === 'Все поручения с итогом');
    expect(allDone!.event).toEqual({ kind: 'created_closed' });
    expect(allDone!.steps[0]).toMatchObject({
      kind: 'transition',
      to: {
        kind: 'button',
        typeId: INCOMING_TYPE_ID,
        transitionId: transitionId('auto_awaiting'),
      },
    });
    expect(allDone!.conditions[0]).toMatchObject({
      kind: 'records',
      query: {
        subject: { kind: 'self' },
        where: [
          { kind: 'type_is', typeId: INCOMING_TYPE_ID },
          { kind: 'stage_is', stageId: stageId('in_work') },
        ],
        quantifier: 'any',
      },
    });
    const reopened = document.rules!.find((rule) => rule.name === 'Поручение вернулось в работу');
    expect(reopened!.steps[0]).toMatchObject({
      kind: 'transition',
      to: { kind: 'button', transitionId: transitionId('auto_back') },
    });
  });

  it('кнопки резолюции жмёт адресат, закрытие — расписавший, служебные — без держателя', () => {
    const byCode = new Map(incoming.workflow.transitions.map((item) => [item.code, item]));
    expect(byCode.get('to_execution')!.rules.conditions).toEqual([
      { kind: 'role_in', roles: ['addressee'] },
    ]);
    expect(byCode.get('assignments_done')!.rules.conditions).toEqual([
      { kind: 'role_in', roles: ['executor'] },
    ]);
    expect(byCode.get('close_answered')!.rules.conditions).toEqual([
      { kind: 'role_in', roles: ['resolver'] },
    ]);
    expect(byCode.get('close_answered')!.intent).toBeUndefined();
    for (const code of ['auto_awaiting', 'auto_back', 'close_answered_in_work']) {
      expect(byCode.get(code)!.intent).toBe('service');
    }
  });

  it('«Ознакомлен» собирает отметки получателей ознакомления (#434)', async () => {
    const document = await documentOf(incoming.workflow);
    const acquainted = document.transitions.find((transition) => transition.code === 'acquainted');
    // Сбор на границе публикации: умолчания схемы дозаполнены разбором засева.
    expect(acquainted!.press).toEqual({
      sources: [{ kind: 'role', roles: ['reader'] }],
      quorum: { kind: 'all' },
      order: 'parallel',
      excludeAuthor: false,
    });
    // Остальные кнопки маршрута — обычные: сбора нет.
    expect(document.transitions.filter((transition) => transition.press)).toHaveLength(1);
  });
});

describe('маршрут информационного письма — ознакомление без поручений (#463)', () => {
  const info = LETTER_CATALOG_PROCESS_TYPES[1]!;
  const incoming = LETTER_CATALOG_PROCESS_TYPES[0]!;

  it('тип: второе входящее, серия «Вх» общая с входящим', () => {
    expect(info.type).toMatchObject({
      code: 'letter-incoming-info',
      name: 'Информационное письмо',
      category: 'letter',
      direction: 'incoming',
      sortOrder: 12,
    });
    // Номера «Вх-ГГГГ/N» — один счётчик на направление: серия та же.
    expect(info.type.numbering).toEqual(incoming.type.numbering);
    expect(info.type.numbering!.code).toBe('letter-incoming');
  });

  it('стадии и кнопки: регистрация, ознакомление и отмены — без поручений', () => {
    expect(info.workflow.stages.map((stage) => stage.code)).toEqual([
      'new',
      'on_resolution',
      'acquainting',
      'acquainted',
      'not_registered',
      'registered_by_mistake',
    ]);
    expect(info.workflow.transitions.map((item) => item.code)).toEqual([
      'register',
      'close_unregistered',
      'cancel_registration',
      'to_acquaint',
      'acquainted',
    ]);
    // Резолюции-поручений у информационного нет: ни действий, ни правил.
    expect(info.workflow.actions ?? []).toEqual([]);
    expect(info.workflow.rules ?? []).toEqual([]);
  });

  it('«Ознакомить»: окно получателей и срока, гейт, расписавший = нажавший', async () => {
    const document = await documentOf(info.workflow);
    const toAcquaint = document.transitions.find((item) => item.code === 'to_acquaint')!;
    expect(toAcquaint.display).toBe('primary');
    expect(toAcquaint.rules.conditions).toEqual([{ kind: 'role_in', roles: ['addressee'] }]);
    expect(toAcquaint.rules.validators).toEqual([{ kind: 'fields_required', fields: ['readers'] }]);
    expect(toAcquaint.form).toEqual({
      enabled: true,
      sections: [{ kind: 'fields', fields: ['readers', 'deadline'] }],
    });
    expect(toAcquaint.rules.steps).toEqual([
      expect.objectContaining({
        kind: 'set_fields',
        writes: [{ field: 'resolver', value: { kind: 'actor' } }],
      }),
      expect.objectContaining({
        kind: 'notify',
        recipients: [{ kind: 'role', roles: ['reader'] }],
      }),
    ]);
  });

  it('«Ознакомлен» собирает отметки получателей — как у входящего (#434)', async () => {
    const document = await documentOf(info.workflow);
    const acquainted = document.transitions.find((item) => item.code === 'acquainted')!;
    expect(acquainted.press).toEqual({
      sources: [{ kind: 'role', roles: ['reader'] }],
      quorum: { kind: 'all' },
      order: 'parallel',
      excludeAuthor: false,
    });
    // Остальные кнопки маршрута — обычные: сбора нет.
    expect(document.transitions.filter((transition) => transition.press)).toHaveLength(1);
  });
});
