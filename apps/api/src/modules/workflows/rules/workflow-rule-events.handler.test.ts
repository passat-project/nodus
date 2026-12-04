/* eslint-disable nodus-internal/max-lines-warn -- обработчики событий правил (#448): запись задачи/письма и папка дерева — один путь постановки задания */
import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type WorkflowRule,
} from '@nodus/contracts';

import {
  NodeCreatedRuleHandler,
  NodeUpdatedRuleHandler,
  RuleEventWriter,
  TaskCreatedRuleHandler,
} from './workflow-rule-events.handler.js';
import { ruleJobId } from './workflow-rules.queue.js';
import type { NodeKindRule } from './workflow-rules.repository.js';

/** Юнит-сценарии обработчиков событий правил (#448): кто из правил маршрута
 *  получает задание, какой ключ у задания и что событие не про запись — не
 *  повод читать маршрут. События папки дерева проекта (#448/#38) — тот же
 *  путь с хостом-папкой: вид из события или из записи, поле — из изменённых. */

const WORKFLOW = '00000000-0000-4000-8000-0000000000f1';
const TYPE = '00000000-0000-4000-8000-0000000000c1';
const TASK = '00000000-0000-4000-8000-0000000000a1';
const LETTER = '00000000-0000-4000-8000-0000000000a2';
const NODE = '00000000-0000-4000-8000-0000000000a3';
const PROJECT = '00000000-0000-4000-8000-0000000000a4';
const KIND = '00000000-0000-4000-8000-0000000000c2';
const OTHER_KIND = '00000000-0000-4000-8000-0000000000c3';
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
  nodeRules: NodeKindRule[] = [],
) {
  const queue = { enqueue: vi.fn(async () => undefined) };
  const repo = {
    publishedRules: vi.fn(async () => rules),
    rulesForNodeKind: vi.fn(async () => nodeRules),
  };
  const types = { workflowIdOf: vi.fn(async () => WORKFLOW) };
  const workflows = { findStageById: vi.fn(async () => ({ id: STAGE, ...stage })) };
  const records = {
    // Хозяин-папка читается тем же портом (`self`): вид — в `typeId`.
    selection: vi.fn(async (host: { kind: string; id: string }) => ({
      records: [
        {
          kind: host.kind,
          id: host.id,
          typeId: host.kind === 'node' ? KIND : TYPE,
          stageId: host.kind === 'node' ? null : STAGE,
        },
      ],
      overflowed: false,
    })),
  };
  const origins = { originOf: vi.fn(async () => null) };
  const writer = new RuleEventWriter(
    repo as never,
    queue as never,
    types as never,
    workflows as never,
    records as never,
    origins as never,
    { setContext: vi.fn(), warn: vi.fn() } as never,
  );
  return { writer, queue, repo, types, workflows, records, origins };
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

  it('созданная задача получила итог — задание правилу письма-источника с записью события (#463)', async () => {
    const made = makeWriter([rule('r1', { event: { kind: 'created_closed' } })]);
    made.origins.originOf.mockResolvedValueOnce({ kind: 'letter', id: LETTER } as never);
    made.records.selection
      .mockResolvedValueOnce({ records: [], overflowed: false } as never)
      .mockResolvedValueOnce({
        records: [{ kind: 'letter', id: LETTER, typeId: TYPE, stageId: STAGE }],
        overflowed: false,
      } as never);
    await made.writer.write(
      event(TASK_EVENTS.STAGE_CHANGED, {
        taskId: TASK,
        toStageId: STAGE,
        fromState: 'active',
        toState: 'closed',
      }),
    );
    expect(made.origins.originOf).toHaveBeenCalledWith(TASK);
    expect(made.queue.enqueue).toHaveBeenLastCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'letter',
        recordId: LETTER,
        eventId: EVENT,
        eventRecord: { kind: 'task', id: TASK },
      },
    ]);
  });

  it('вернулась в работу — только «вернулась», «получила итог» не будится (#463)', async () => {
    const made = makeWriter([
      rule('closed', { event: { kind: 'created_closed' } }),
      rule('reopened', { event: { kind: 'created_reopened' } }),
    ]);
    made.origins.originOf.mockResolvedValueOnce({ kind: 'letter', id: LETTER } as never);
    await made.writer.write(
      event(TASK_EVENTS.STAGE_CHANGED, { taskId: TASK, fromState: 'closed', toState: 'active' }),
    );
    const last = made.queue.enqueue.mock.calls.at(-1) as unknown as [{ ruleIds: string[] }[]];
    expect(last[0][0]!.ruleIds).toEqual(['reopened']);
  });

  it('смена стадии без входа/выхода из итога источник не трогает (#463)', async () => {
    const made = makeWriter([rule('r1', { event: { kind: 'created_closed' } })]);
    await made.writer.write(
      event(TASK_EVENTS.STAGE_CHANGED, { taskId: TASK, fromState: 'active', toState: 'done' }),
    );
    expect(made.origins.originOf).not.toHaveBeenCalled();
  });

  it('обычное событие записи не будит правила «созданная задача» (#463)', async () => {
    const made = makeWriter([rule('r1', { event: { kind: 'created_closed' } })]);
    await made.writer.write(event(TASK_EVENTS.CREATED, { taskId: TASK }));
    expect(made.queue.enqueue).toHaveBeenCalledWith([]);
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
    expect(NodeCreatedRuleHandler.eventType).toBe(PROJECT_EVENTS.NODE_CREATED);
    expect(NodeUpdatedRuleHandler.eventType).toBe(PROJECT_EVENTS.NODE_UPDATED);
  });
});

describe('RuleEventWriter — события папки дерева проекта (#448/#38)', () => {
  const nodeRule = (extra: Partial<WorkflowRule> = {}): WorkflowRule =>
    rule('r1', { event: { kind: 'node_created', kindId: KIND }, ...extra });

  const createdNode = (kindId = KIND) =>
    event(PROJECT_EVENTS.NODE_CREATED, {
      projectId: PROJECT,
      nodeId: NODE,
      parentId: null,
      kindId,
      name: 'Папка',
    });

  const updatedNode = (fields: string[], kindId?: string) =>
    event(PROJECT_EVENTS.NODE_UPDATED, {
      projectId: PROJECT,
      nodeId: NODE,
      fields,
      ...(kindId ? { kindId } : {}),
    });

  it('«папка появилась» ставит задание с хостом-папкой и ключом запуска', async () => {
    const made = makeWriter([], undefined, [{ workflowId: WORKFLOW, rule: nodeRule() }]);
    await made.writer.write(createdNode());
    expect(made.repo.rulesForNodeKind).toHaveBeenCalledWith(KIND);
    expect(made.queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'node',
        recordId: NODE,
        eventId: EVENT,
      },
    ]);
    // Вид папки пришёл событием — запись не читается.
    expect(made.records.selection).not.toHaveBeenCalled();
    expect(
      ruleJobId({
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'node',
        recordId: NODE,
        eventId: EVENT,
      }),
    ).toBe(`${WORKFLOW}__${NODE}__${EVENT}`);
  });

  it('правило чужого вида папки не получает задание', async () => {
    const made = makeWriter([], undefined, [
      {
        workflowId: WORKFLOW,
        rule: rule('r1', { event: { kind: 'node_created', kindId: OTHER_KIND } }),
      },
    ]);
    await made.writer.write(createdNode());
    expect(made.queue.enqueue).toHaveBeenCalledWith([]);
  });

  it('«поле папки изменено»: поле ищется среди изменённых, вид — из записи', async () => {
    const made = makeWriter([], undefined, [
      {
        workflowId: WORKFLOW,
        rule: rule('r1', { event: { kind: 'node_field_changed', kindId: KIND, field: FIELD } }),
      },
    ]);
    await made.writer.write(updatedNode(['name', FIELD]));
    expect(made.records.selection).toHaveBeenCalledWith(
      { kind: 'node', id: NODE },
      { kind: 'self' },
    );
    expect(made.queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'node',
        recordId: NODE,
        eventId: EVENT,
      },
    ]);
  });

  it('другое поле правки папки правила не запускает', async () => {
    const made = makeWriter([], undefined, [
      {
        workflowId: WORKFLOW,
        rule: rule('r1', { event: { kind: 'node_field_changed', kindId: KIND, field: FIELD } }),
      },
    ]);
    await made.writer.write(updatedNode(['name']));
    expect(made.queue.enqueue).toHaveBeenCalledWith([]);
  });

  it('правка со сменой вида берёт вид из события, выключенное правило пропускается', async () => {
    const made = makeWriter([], undefined, [
      { workflowId: WORKFLOW, rule: nodeRule({ enabled: false }) },
    ]);
    await made.writer.write(updatedNode([], KIND));
    expect(made.repo.rulesForNodeKind).toHaveBeenCalledWith(KIND);
    expect(made.records.selection).not.toHaveBeenCalled();
    expect(made.queue.enqueue).toHaveBeenCalledWith([]);
  });

  it('папка без вида (удалена) — очередь не трогается', async () => {
    const made = makeWriter([], undefined, [{ workflowId: WORKFLOW, rule: nodeRule() }]);
    made.records.selection.mockResolvedValueOnce({ records: [], overflowed: false } as never);
    await made.writer.write(updatedNode(['name']));
    expect(made.repo.rulesForNodeKind).not.toHaveBeenCalled();
    expect(made.queue.enqueue).not.toHaveBeenCalled();
  });

  it('правила разных маршрутов — по заданию на маршрут', async () => {
    const other = '00000000-0000-4000-8000-0000000000f2';
    const made = makeWriter([], undefined, [
      { workflowId: WORKFLOW, rule: nodeRule() },
      {
        workflowId: other,
        rule: rule('r2', { event: { kind: 'node_created', kindId: KIND } }),
      },
    ]);
    await made.writer.write(createdNode());
    expect(made.queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'node',
        recordId: NODE,
        eventId: EVENT,
      },
      {
        workflowId: other,
        ruleIds: ['r2'],
        recordKind: 'node',
        recordId: NODE,
        eventId: EVENT,
      },
    ]);
  });

  it('BIZ-06.2: task.deleted последнего открытого поручения будит created_closed у письма-источника', async () => {
    const made = makeWriter([rule('r1', { event: { kind: 'created_closed' } })]);
    (made.origins as Record<string, unknown>).statsForSource = vi.fn(async () => ({
      total: 2,
      closed: 2,
      spentMinutes: 0,
    }));
    made.origins.originOf.mockResolvedValueOnce({ kind: 'letter', id: LETTER } as never);
    made.records.selection.mockResolvedValueOnce({
      records: [{ kind: 'letter', id: LETTER, typeId: TYPE, stageId: STAGE }],
      overflowed: false,
    } as never);

    await made.writer.write(event(TASK_EVENTS.DELETED, { taskId: TASK }));

    expect(made.queue.enqueue).toHaveBeenCalledWith([
      expect.objectContaining({
        workflowId: WORKFLOW,
        ruleIds: ['r1'],
        recordKind: 'letter',
        recordId: LETTER,
      }),
    ]);
  });
});
