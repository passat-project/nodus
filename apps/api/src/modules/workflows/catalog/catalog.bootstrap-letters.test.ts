import { describe, expect, it } from 'vitest';

import { catalogUuid } from './catalog-ids.js';
import { CATALOG_PROCESS_TYPES, CATALOG_REVISION } from './system-catalog.js';
import { setup, stale, uuidFor, wfId } from './catalog-bootstrap.test-helper.js';

const INCOMING = wfId('letter.incoming');
const INCOMING_INFO = wfId('letter.incoming_info');
const OUTGOING = wfId('letter.outgoing');

describe('CatalogBootstrap — письма (#55, Р5)', () => {
  it('сеет типы, маршруты, серии «Вх»/«Исх»; регистрация — окно и assign_number', async () => {
    const { bootstrap, repo } = setup({
      workflows: {
        'letter.incoming': { customizedAt: null, catalogRevision: 0 },
        'letter.outgoing': { customizedAt: null, catalogRevision: 0 },
      },
      emptyWorkflows: [INCOMING, OUTGOING],
    });
    await bootstrap.ensure();

    expect(repo.ensureSeries).toHaveBeenCalledWith(expect.anything(), {
      code: 'letter-incoming',
      prefix: 'Вх',
      name: 'Входящие письма',
    });
    expect(repo.ensureSeries).toHaveBeenCalledWith(expect.anything(), {
      code: 'letter-outgoing',
      prefix: 'Исх',
      name: 'Исходящие письма',
    });
    expect(repo.ensureType).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        code: 'letter-incoming',
        category: 'letter',
        direction: 'incoming',
        config: expect.objectContaining({
          numbering: { seriesId: 'series-letter-incoming' },
        }),
      }),
    );

    const created = repo.createTransition.mock.calls.filter((call) => call[1] === INCOMING);
    expect(created).toHaveLength(CATALOG_PROCESS_TYPES[2]!.workflow.transitions.length);
    const register = created.find(
      (call) => (call[3] as { name: string }).name === 'Зарегистрировать',
    );
    expect(register![3]).toMatchObject({
      display: 'primary',
      form: { enabled: true, sections: [{ kind: 'registration' }] },
      rules: {
        conditions: [{ kind: 'permission', permission: 'correspondence.register' }],
        // Адресату — уведомление «на резолюцию» (#463, кейс канцелярии).
        steps: [{ kind: 'assign_number' }, expect.objectContaining({ kind: 'notify' })],
      },
    });
  });

  it('ревизия 11: второй входящий тип «Информационное письмо» — серия «Вх» общая (#463)', async () => {
    const { bootstrap, repo } = setup({
      workflows: { 'letter.incoming_info': { customizedAt: null, catalogRevision: 0 } },
      emptyWorkflows: [INCOMING_INFO],
    });
    await bootstrap.ensure();

    expect(repo.ensureType).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        code: 'letter-incoming-info',
        name: 'Информационное письмо',
        category: 'letter',
        direction: 'incoming',
        config: expect.objectContaining({ numbering: { seriesId: 'series-letter-incoming' } }),
      }),
    );
    expect(repo.ensureWorkflow).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ code: 'letter.incoming_info', kind: 'letter' }),
    );

    const stages = repo.createStage.mock.calls
      .filter((call) => call[1] === INCOMING_INFO)
      .map((call) => call[2]);
    expect(stages).toEqual([
      'new',
      'on_resolution',
      'acquainting',
      'acquainted',
      'not_registered',
      'registered_by_mistake',
    ]);
    const transitions = repo.createTransition.mock.calls
      .filter((call) => call[1] === INCOMING_INFO)
      .map((call) => call[2]);
    expect(transitions).toEqual([
      'register',
      'close_unregistered',
      'cancel_registration',
      'to_acquaint',
      'acquainted',
    ]);

    // Оба входящих типа берут одну серию: счётчик «Вх-ГГГГ/N» на направление общий.
    const configOf = (code: string) =>
      repo.ensureType.mock.calls.find((call) => call[1].code === code)![1].config as {
        numbering?: { seriesId?: string };
      };
    expect(configOf('letter-incoming-info').numbering).toEqual(
      configOf('letter-incoming').numbering,
    );
  });

  it('ревизия 4: резолюция, поручения, ознакомление и итоги входящего', async () => {
    const { bootstrap, repo } = setup({
      workflows: {
        'letter.incoming': { customizedAt: null, catalogRevision: 0 },
        'letter.outgoing': { customizedAt: null, catalogRevision: 0 },
        ...stale('task.assignment'),
      },
      emptyWorkflows: [INCOMING, OUTGOING],
    });
    await bootstrap.ensure();

    const stages = repo.createStage.mock.calls
      .filter((call) => call[1] === INCOMING)
      .map((call) => call[2]);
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

    const transitions = repo.createTransition.mock.calls.filter((call) => call[1] === INCOMING);
    expect(transitions.map((call) => call[2])).toEqual([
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

    const dataOf = (code: string) =>
      transitions.find((call) => call[2] === code)![3] as {
        display: string;
        intent: string;
        form: { enabled: boolean; sections: { kind: string; fields?: string[] }[] };
        press: unknown;
        rules: {
          conditions: unknown[];
          validators: { kind: string; fields?: string[] }[];
          steps: { kind: string }[];
        };
      };

    // «На исполнение»: окно «Поля», гейт заполненности, расписавший = нажавший.
    expect(dataOf('to_execution')).toMatchObject({
      display: 'primary',
      form: {
        enabled: true,
        sections: [
          {
            kind: 'fields',
            fields: ['resolution', 'executor', 'deadline', 'project', 'observers'],
          },
        ],
      },
      rules: {
        conditions: [{ kind: 'role_in', roles: ['addressee'] }],
        validators: [{ kind: 'fields_required', fields: ['resolution', 'executor'] }],
      },
    });
    expect(dataOf('to_execution').rules.steps).toEqual([
      expect.objectContaining({
        kind: 'set_fields',
        writes: [{ field: 'resolver', value: { kind: 'actor' } }],
      }),
      expect.objectContaining({
        kind: 'notify',
        recipients: [{ kind: 'role', roles: ['executor'] }],
      }),
    ]);

    // «Расписать сразу»: по задаче на строку окна, шаблон «Поручение».
    expect(dataOf('distribute_now').rules.validators).toEqual([
      { kind: 'fields_required', fields: ['resolution'] },
      expect.objectContaining({
        kind: 'records',
        query: { subject: { kind: 'project' }, where: [], quantifier: 'any' },
      }),
    ]);
    expect(dataOf('distribute_now').rules.steps[1]).toMatchObject({
      kind: 'create_tasks',
      templateId: catalogUuid('task.assignment', 'template', 'assignment'),
      mode: { kind: 'rows' },
      untilClosed: false,
    });

    // Служебные кнопки: держателя не дают, правила жмут их автоматикой.
    expect(dataOf('auto_awaiting').intent).toBe('service');
    expect(dataOf('auto_back').intent).toBe('service');
    expect(dataOf('close_answered_in_work').intent).toBe('service');
    expect(dataOf('close_answered').intent).toBe('action');

    // «Ознакомлен» (#434): сбор отметок получателей ознакомления — все, сразу,
    // автор не исключается; у остальных кнопок сбора нет.
    expect(dataOf('acquainted').press).toEqual({
      sources: [{ kind: 'role', roles: ['reader'] }],
      quorum: { kind: 'all' },
      order: 'parallel',
      excludeAuthor: false,
    });
    expect(dataOf('to_execution').press).toBeNull();

    // Действия: «+ Поручение» на «Расписывается» и «В работе» — одна задача с
    // формой создания в окне; «Передать другому руководителю» пишет адресата.
    const actions = repo.createAction.mock.calls.filter((call) => call[1] === INCOMING);
    expect(actions.map((call) => call[2])).toEqual([
      'add_assignment',
      'add_assignment_in_work',
      'transfer',
      'change_executor',
    ]);
    expect(actions[0]![3]).toMatchObject({
      stageId: uuidFor('distributing'),
      form: { enabled: false, sections: [] },
    });
    expect(actions[0]![3].rules.steps[0]).toMatchObject({
      kind: 'create_tasks',
      mode: { kind: 'single' },
      form: true,
      untilClosed: false,
    });
    expect(actions[2]![3].rules.steps[0]).toMatchObject({
      kind: 'notify',
      recipients: [{ kind: 'role', roles: ['addressee'] }],
    });

    // Правила: id стабильны, ссылки на тип и кнопки правила разрешены.
    const [, rulesWorkflow, rules] = repo.saveRules.mock.calls.find(
      (call) => call[1] === INCOMING,
    )!;
    expect(rulesWorkflow).toBe(INCOMING);
    expect(rules.map((rule: { id: string }) => rule.id)).toEqual([
      catalogUuid('letter.incoming', 'rule', 'assignment_result_to_chat'),
      catalogUuid('letter.incoming', 'rule', 'all_assignments_done'),
      catalogUuid('letter.incoming', 'rule', 'assignment_reopened'),
    ]);
    const allDone = rules.find((rule: { name: string }) => rule.name === 'Все поручения с итогом')!;
    expect(allDone.steps[0]).toMatchObject({
      kind: 'transition',
      to: {
        kind: 'button',
        typeId: catalogUuid('type', 'letter-incoming'),
        transitionId: catalogUuid('letter.incoming', 'transition', 'auto_awaiting'),
      },
    });
    expect(allDone.steps[1]).toMatchObject({
      kind: 'notify',
      recipients: [{ kind: 'role', roles: ['resolver'] }],
    });

    // Шаблон «Поручение»: название — тема письма, описание — текст резолюции
    // (#463), срок — срок письма.
    expect(repo.upsertTemplate).toHaveBeenCalledWith(expect.anything(), {
      id: catalogUuid('task.assignment', 'template', 'assignment'),
      typeId: catalogUuid('type', 'task.assignment'),
      sortOrder: 0,
      body: {
        name: 'Поручение',
        title: { kind: 'system', source: { kind: 'self' }, entity: 'letter', key: 'resolution' },
        description: {
          kind: 'system',
          source: { kind: 'self' },
          entity: 'letter',
          key: 'subject',
        },
        fields: [],
        assignee: { kind: 'ask' },
        deadline: {
          kind: 'formula',
          formula: { kind: 'system', source: { kind: 'self' }, entity: 'letter', key: 'deadline' },
        },
      },
    });
  });

  it('повтор ревизии: письма не перезасеваются', async () => {
    const { bootstrap, repo } = setup();
    await bootstrap.ensure();
    const letterWorkflows = new Set([INCOMING, OUTGOING]);
    expect(repo.createTransition.mock.calls.filter((call) => letterWorkflows.has(call[1]))).toEqual(
      [],
    );
    expect(repo.createStage.mock.calls.filter((call) => letterWorkflows.has(call[1]))).toEqual([]);
    expect(repo.createAction.mock.calls.filter((call) => letterWorkflows.has(call[1]))).toEqual([]);
    expect(repo.saveRules.mock.calls.filter((call) => letterWorkflows.has(call[1]))).toEqual([]);
    expect(
      repo.applyWorkflowRevision.mock.calls.filter((call) => letterWorkflows.has(call[1])),
    ).toEqual([]);
  });

  it('ревизии независимы: ревизия задач не перезасевает письма', async () => {
    const { bootstrap, repo } = setup({ workflows: stale('task.default') });
    await bootstrap.ensure();
    const letterCalls = repo.updateTransition.mock.calls.filter((call) => call[1] === INCOMING);
    expect(letterCalls).toHaveLength(0);
    expect(repo.applyWorkflowRevision).toHaveBeenCalledWith(
      expect.anything(),
      wfId('task.default'),
      CATALOG_REVISION,
      expect.any(String),
    );
  });
});
