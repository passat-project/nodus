import { describe, expect, it } from 'vitest';
import type { WorkflowStep } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import {
  selectionPhrase,
  stepPhrase,
  stepsPreview,
  type StepPhraseLookups,
} from './step-phrases.js';

const s = ui.automation.steps;
const p = s.phrase;
const condition = ui.automation.condition;
const templates = ui.automation.templates;

const USER = '00000000-0000-4000-8000-000000000011';
const TYPE = '00000000-0000-4000-8000-000000000021';
const BUTTON = '00000000-0000-4000-8000-000000000031';
const STAGE = '00000000-0000-4000-8000-000000000041';
const FIELD_ID = '00000000-0000-4000-8000-000000000051';
const OTHER_ID = '00000000-0000-4000-8000-000000000061';
const TEMPLATE_ID = '00000000-0000-4000-8000-000000000071';
const FIELD = `cf.${FIELD_ID}`;
const OTHER_FIELD = `cf.${OTHER_ID}`;

/** Заглушка справочников: известные имена — по id, остальное удалено. */
const lookups: StepPhraseLookups = {
  fieldName: (key) => (key === FIELD ? 'Номер' : null),
  typeName: (id) => (id === TYPE ? 'Задание' : null),
  buttonName: (_typeId, transitionId) => (transitionId === BUTTON ? 'Завершить' : null),
  stageName: (id) => (id === STAGE ? 'Готово' : null),
  userName: (id) => (id === USER ? 'Иван' : null),
  templateName: (id) => (id === TEMPLATE_ID ? 'Поручение' : null),
};

const self = { subject: { kind: 'self' } as const, where: [], excludeHost: false };
const subtasks = { subject: { kind: 'subtasks' } as const, where: [], excludeHost: false };

describe('stepPhrase — шаг словами (#634)', () => {
  it('ветвление и номер — «до смены статуса»', () => {
    expect(
      stepPhrase({ kind: 'route_if', when: 'approver_is_actor', toStageId: STAGE }, lookups),
    ).toBe(`${p.routeIf} «Готово»`);
    expect(stepPhrase({ kind: 'route_if_accept_required', stageCode: 'accept' }, lookups)).toBe(
      s.route_if_accept_required,
    );
    expect(stepPhrase({ kind: 'assign_number', fieldId: FIELD_ID }, lookups)).toBe(
      `${p.assignNumber} «Номер»`,
    );
    expect(stepPhrase({ kind: 'assign_number' }, lookups)).toBe(s.assign_number);
  });

  it('изменить поля — какие поля и какие записи', () => {
    const write = { field: 'deadline' as const, value: { kind: 'value' as const, value: null } };
    expect(
      stepPhrase({ kind: 'set_fields', condition: null, target: self, writes: [write] }, lookups),
    ).toBe(`${p.setFields} «${s.systemFields.deadline}» · ${condition.subjects.self}`);
    expect(
      stepPhrase({ kind: 'set_fields', condition: null, target: self, writes: [] }, lookups),
    ).toBe(p.setFieldsNone);
  });

  it('назначить людей — роль и какие записи', () => {
    const step: WorkflowStep = {
      kind: 'set_participants',
      condition: null,
      target: self,
      assignee: { kind: 'record', role: 'assignee' },
      coexecutors: null,
      observers: null,
    };
    expect(stepPhrase(step, lookups)).toBe(
      `Назначить ответственным: ${s.recordRoles.assignee.toLowerCase()} · ${condition.subjects.self}`,
    );
  });

  it('связать записи — вид связи и выборка', () => {
    const step: WorkflowStep = {
      kind: 'link_records',
      condition: null,
      target: { subject: { kind: 'folder_tasks' }, where: [], excludeHost: false },
      relation: 'relates',
      direction: 'out',
    };
    const phrase = stepPhrase(step, lookups);
    expect(phrase).toContain(s.relations.relates.toLowerCase());
    expect(phrase).toContain(condition.subjects.folder_tasks.toLowerCase());
  });

  it('перевести — итог или кнопка типа, выборка и цепочка', () => {
    expect(
      stepPhrase(
        {
          kind: 'transition',
          condition: null,
          target: subtasks,
          to: { kind: 'outcome', outcome: 'success' },
          writes: [],
          comment: '',
          runTargetSteps: false,
        },
        lookups,
      ),
    ).toBe(
      `${p.transitionOutcome} «${ui.automation.outcomeSuccess}» · ${condition.subjects.subtasks}`,
    );

    const button: WorkflowStep = {
      kind: 'transition',
      condition: null,
      target: subtasks,
      to: { kind: 'button', typeId: TYPE, transitionId: BUTTON },
      writes: [],
      comment: '',
      runTargetSteps: true,
    };
    expect(stepPhrase(button, lookups)).toBe(
      `${p.transitionButton} «Завершить» ${p.typed} «Задание» · ${condition.subjects.subtasks} · ${p.cascade}`,
    );
  });

  it('для каждой записи — выборка и число вложенных шагов', () => {
    expect(
      stepPhrase({ kind: 'for_each', condition: null, target: subtasks, steps: [] }, lookups),
    ).toBe(`${p.forEach}: ${condition.subjects.subtasks.toLowerCase()} — 0 ${p.nestedCount[2]}`);
  });

  it('уведомить — получатели и текст', () => {
    expect(
      stepPhrase(
        {
          kind: 'notify',
          condition: null,
          recipients: [{ kind: 'users', userIds: [USER] }],
          text: { kind: 'text', text: 'Привет' },
        },
        lookups,
      ),
    ).toBe(`${p.notify}: Иван · «Привет»`);
  });

  it('написать в чат — канал и текст', () => {
    expect(
      stepPhrase(
        {
          kind: 'post_message',
          condition: null,
          to: 'record_chat',
          text: { kind: 'text', text: 'Привет' },
        },
        lookups,
      ),
    ).toBe(`${p.postMessage} ${s.channels.record_chat.toLowerCase()} · «Привет»`);
  });

  it('создать задачи — шаблон, место, «по каждому», защита от повтора', () => {
    const step = (patch: Partial<WorkflowStep> = {}): WorkflowStep =>
      ({
        kind: 'create_tasks',
        condition: null,
        templateId: TEMPLATE_ID,
        place: { kind: 'same_folder' },
        mode: { kind: 'single' },
        untilClosed: false,
        ...patch,
      }) as WorkflowStep;
    const create = `${templates.phrase.create} «Поручение»`;
    const place = (kind: keyof typeof templates.step.places) =>
      templates.step.places[kind].toLowerCase();

    expect(stepPhrase(step(), lookups)).toBe(`${create} · ${place('same_folder')}`);
    expect(stepPhrase(step({ place: { kind: 'related', relation: 'relates' } }), lookups)).toBe(
      `${create} · ${place('related')}`,
    );
    // Режим «по каждому» и защита от повтора — те же слова, что в карточке шага.
    expect(
      stepPhrase(
        step({
          mode: { kind: 'per_value', source: { kind: 'departments', ids: [] } },
          untilClosed: true,
        }),
        lookups,
      ),
    ).toBe(
      `${create} · ${place('same_folder')} · ${templates.phrase.perValue} · ${templates.phrase.guard}`,
    );
    // Удалённый шаблон называется прямо.
    expect(stepPhrase(step({ templateId: OTHER_ID }), lookups)).toBe(
      `${templates.phrase.create} «${templates.phrase.deletedTemplate}» · ${place('same_folder')}`,
    );
  });

  it('условие «если» добавляется к фразе шага', () => {
    const step: WorkflowStep = {
      kind: 'set_fields',
      condition: {
        kind: 'records',
        query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
      },
      target: self,
      writes: [{ field: 'deadline', value: { kind: 'value', value: null } }],
    };
    const phrase = stepPhrase(step, lookups);
    expect(phrase).toContain(` · ${p.ifRecords}`);
    expect(phrase).toContain(condition.quantifiers.all.toLowerCase());
  });

  it('удалённое поле называется прямо', () => {
    expect(stepPhrase({ kind: 'assign_number', fieldId: OTHER_ID }, lookups)).toBe(
      `${p.assignNumber} «${p.deletedField}»`,
    );
    expect(
      selectionPhrase(
        { subject: { kind: 'ref_field', field: OTHER_FIELD }, where: [], excludeHost: false },
        lookups,
      ),
    ).toContain(`«${p.deletedField}»`);
  });

  it('предпросмотр — по фразе на каждый шаг, в порядке исполнения', () => {
    const preview = stepsPreview(
      [
        { kind: 'assign_number', fieldId: FIELD_ID },
        {
          kind: 'post_message',
          condition: null,
          to: 'record_chat',
          text: { kind: 'text', text: 'Привет' },
        },
      ],
      lookups,
    );
    expect(preview).toEqual([
      `${p.assignNumber} «Номер»`,
      `${p.postMessage} ${s.channels.record_chat.toLowerCase()} · «Привет»`,
    ]);
  });
});
