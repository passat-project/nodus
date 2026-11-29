import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type WorkflowRule,
} from '@nodus/contracts';

import { RuleEventWriter, TaskCreatedRuleHandler } from './workflow-rule-events.handler.js';
import { ruleJobId } from './workflow-rules.queue.js';

/** Юнит-сценарии обработчиков событий правил (#448): кто из правил маршрута
 *  получает задание, какой ключ у задания и что событие не про запись — не
 *  повод читать маршрут. */

const WORKFLOW = '00000000-0000-4000-8000-0000000000f1';
const TYPE = '00000000-0000-4000-8000-0000000000c1';
const TASK = '00000000-0000-4000-8000-0000000000a1';
const LETTER = '00000000-0000-4000-8000-0000000000a2';
const EVENT = '00000000-0000-4000-8000-0000000000e1';
const STAGE = '00000000-0000-4000-8000-0000000000d2';
const FIELD = 'cf.11111111-1111-4111-8111-111111111111';

const rule = (id: string, extra: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id,
  name: `Правило ${id}`,
  enabled: true,
  ownerId: null,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [
    {
      kind: 'post_message',
      condition: null,
      to: 'record_chat',
      text: { kind: 'text', text: 'Привет' },
    },
  ],
  onAutomation: false,
  ...extra,
});

function makeWriter(
  rules: WorkflowRule[],
  stage: { resultIssued: boolean } = { resultIssued: false },
) {
  const queue = { enqueue: vi.fn(async () => undefined) };
  const repo = { publishedRules: vi.fn(async () => rules) };
  const types = { workflowIdOf: vi.fn(async () => WORKFLOW) };
  const workflows = { findStageById: vi.fn(async () => ({ id: STAGE, ...stage })) };
  const records = {
    selection: vi.fn(async () => ({
      records: [{ kind: 'task', id: TASK, typeId: TYPE, stageId: STAGE }],
      overflowed: false,
    })),
  };
  const writer = new RuleEventWriter(
    repo as never,
    queue as never,
    types as never,
    workflows as never,
    records as never,
    { setContext: vi.fn(), warn: vi.fn() } as never,
  );
  return { writer, queue, repo, types, workflows, records };
}

function event(
  type: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> {
  return { id: EVENT, type, actorId: null, payload, createdAt: new Date().toISOString() };
}

const created = (taskId = TASK) =>
  event(TASK_EVENTS.CREATED, { taskId, number: 1, audience: [], title: 'Задача' });

describe('RuleEventWriter (#448)', () => {
  it('task.created ставит одно задание правилам «запись создана» с ключом запуска', async () => {
    const made = makeWriter([rule('r1'), rule('r2', { enabled: false })]);
    await made.writer.write(created());
    expect(made.queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'task',
        recordId: TASK,
        eventId: EVENT,
      },
    ]);
    expect(
      ruleJobId({
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'task',
        recordId: TASK,
        eventId: EVENT,
      }),
    ).toBe(`${WORKFLOW}__${TASK}__${EVENT}`);
  });

  it('правила одного события — в одном задании и в порядке документа', async () => {
    const made = makeWriter([
      rule('r2'),
      rule('r1'),
      rule('r3', { event: { kind: 'result_issued' } }),
    ]);
    await made.writer.write(created());
    expect(made.queue.enqueue).toHaveBeenCalledOnce();
    expect(made.queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r2', 'r1'],
        recordKind: 'task',
        recordId: TASK,
        eventId: EVENT,
      },
    ]);
  });

  it('маршрут без правил — очередь не трогается', async () => {
    const made = makeWriter([]);
    await made.writer.write(created());
    expect(made.queue.enqueue).not.toHaveBeenCalled();
  });

  it('событие не про запись (task.assigned) — без чтений маршрута', async () => {
    const made = makeWriter([rule('r1')]);
    await made.writer.write(event(TASK_EVENTS.ASSIGNED, { taskId: TASK, assigneeId: TASK }));
    expect(made.records.selection).not.toHaveBeenCalled();
    expect(made.queue.enqueue).not.toHaveBeenCalled();
  });

  it('смена стадии: задание получает правило на достигнутый статус', async () => {
    const made = makeWriter([
      rule('r1', { event: { kind: 'stage_reached', stageId: STAGE } }),
      rule('r2', { event: { kind: 'stage_reached', stageId: TYPE } }),
    ]);
    await made.writer.write(
      event(TASK_EVENTS.STAGE_CHANGED, { taskId: TASK, toStageId: STAGE, fromStageId: TYPE }),
    );
    expect(made.queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'task',
        recordId: TASK,
        eventId: EVENT,
      },
    ]);
  });

  it('«результат выдан»: срабатывает только статус с отметкой', async () => {
    const marked = makeWriter([rule('r1', { event: { kind: 'result_issued' } })], {
      resultIssued: true,
    });
    await marked.writer.write(event(TASK_EVENTS.STAGE_CHANGED, { taskId: TASK, toStageId: STAGE }));
    expect(marked.queue.enqueue).toHaveBeenCalledOnce();

    const plain = makeWriter([rule('r1', { event: { kind: 'result_issued' } })]);
    await plain.writer.write(event(TASK_EVENTS.STAGE_CHANGED, { taskId: TASK, toStageId: STAGE }));
    expect(plain.queue.enqueue).toHaveBeenCalledWith([]);
  });

  it('«поле изменилось»: ключ атрибута ищется в изменённых полях правки', async () => {
    const made = makeWriter([rule('r1', { event: { kind: 'field_changed', field: FIELD } })]);
    await made.writer.write(
      event(TASK_EVENTS.UPDATED, { taskId: TASK, fields: ['title', FIELD], audience: [] }),
    );
    expect(made.queue.enqueue).toHaveBeenCalledOnce();

    const other = makeWriter([rule('r1', { event: { kind: 'field_changed', field: FIELD } })]);
    await other.writer.write(event(TASK_EVENTS.UPDATED, { taskId: TASK, fields: ['title'] }));
    expect(other.queue.enqueue).toHaveBeenCalledWith([]);
  });

  it('письмо: событие письма ставит задание с видом записи letter', async () => {
    const made = makeWriter([rule('r1', { event: { kind: 'field_changed', field: FIELD } })]);
    made.records.selection.mockResolvedValueOnce({
      records: [{ kind: 'letter', id: LETTER, typeId: TYPE, stageId: STAGE }],
      overflowed: false,
    } as never);
    await made.writer.write(
      event(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER,
        changes: [{ field: FIELD, from: null, to: 'x' }],
      }),
    );
    expect(made.queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'letter',
        recordId: LETTER,
        eventId: EVENT,
      },
    ]);
  });

  it('запись без типа (удалена/без маршрута) — очередь не трогается', async () => {
    const made = makeWriter([rule('r1')]);
    made.records.selection.mockResolvedValueOnce({ records: [], overflowed: false } as never);
    await made.writer.write(created());
    expect(made.queue.enqueue).not.toHaveBeenCalled();
  });

  it('ключ задания без двоеточий (ограничение BullMQ) и уникален на событие', async () => {
    const data = {
      workflowId: WORKFLOW,
      ruleIds: ['a:b'],
      recordKind: 'task' as const,
      recordId: TASK,
      eventId: EVENT,
    };
    const first = ruleJobId(data);
    expect(first).not.toContain(':');
    expect(first).toBe(`${WORKFLOW}__${TASK}__${EVENT}`);
    // Одно задание на событие × запись: другое событие — другой ключ.
    expect(ruleJobId({ ...data, eventId: TYPE })).not.toBe(first);
  });

  it('обработчик-обёртка регистрируется по типу события', () => {
    expect(TaskCreatedRuleHandler.eventType).toBe(TASK_EVENTS.CREATED);
  });
});
