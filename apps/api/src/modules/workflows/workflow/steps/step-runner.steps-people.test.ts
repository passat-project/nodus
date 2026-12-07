import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  WORKFLOW_EVENTS,
  workflowStepSchema,
  type WorkflowStep,
} from '@nodus/contracts';

import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type {
  ConditionHost,
  ConditionRecordData,
} from '../../../custom-fields/ports/condition-records.port.js';
import { StepRunner, type StepOwner, type StepRunContext } from './step-runner.service.js';

/** Шаги каталога (#634), меняющие другие записи: участники, связи,
 *  «для каждой записи» и сообщение в чат — отказы и отметка источника. */

const TX = { tx: true } as never;
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000000d1';
const HOST: ConditionHost = { kind: 'task', id: 't1' };
const ACTOR: WorkflowActor = { id: 'bob', permissions: [] };
const OWNER: StepOwner = { kind: 'button', buttonKind: 'action', id: 'act', name: 'Разослать' };

const step = (raw: Record<string, unknown>): WorkflowStep => workflowStepSchema.parse(raw);

const record = (id: string, extra: Partial<ConditionRecordData> = {}): ConditionRecordData => ({
  kind: 'task',
  id,
  name: `Задача ${id}`,
  typeId: TYPE,
  stageId: null,
  values: {},
  projectId: null,
  parentId: null,
  nodeId: null,
  ...extra,
});

function harness(records: ConditionRecordData[] = [record('a')]) {
  const target = {
    recordKind: 'task',
    writeFields: vi.fn(async () => undefined),
    changeParticipants: vi.fn(async () => undefined),
    link: vi.fn(async () => undefined),
    resolvePeople: vi.fn<(tx: unknown, id: string, source: { kind: string }) => Promise<string[]>>(
      async () => [USER],
    ),
  };
  const runtime = {
    conditionPasses: vi.fn(async () => true),
    matching: vi.fn(async () => ({ records, overflowed: false })),
    isClosed: vi.fn(async () => false),
    visibleOf: vi.fn(
      async (list: readonly ConditionRecordData[]) => new Set(list.map((r) => r.id)),
    ),
  };
  const events = { emit: vi.fn(async () => undefined) };
  const runner = new StepRunner(
    { runtime: vi.fn(async () => runtime) } as never,
    { find: vi.fn((kind: string) => (kind === 'task' ? target : null)) } as never,
    events as never,
    { evaluate: vi.fn(async () => ({ value: 'ok', error: null })) } as never,
    { definitions: vi.fn(async () => []) } as never,
    { create: vi.fn(), openOrigins: vi.fn(async () => []) } as never,
    { findById: vi.fn(async () => null) } as never,
    { options: vi.fn(async () => []) } as never,
    // Каталог типов (#463): форма создания типа шаблона.
    { typeById: vi.fn(async () => null) } as never,
  );
  const transition = vi.fn(async () => undefined);
  const ctx: StepRunContext = { host: HOST, actor: ACTOR, owner: OWNER, depth: 0, transition };
  return { runner, target, runtime, events, ctx };
}

describe('StepRunner — участники шага (#634)', () => {
  it('ответственный, соисполнители и наблюдатели — из источников шага', async () => {
    const made = harness();
    made.target.resolvePeople.mockImplementation(async (...args) =>
      args[2].kind === 'users' ? ['u2'] : [USER],
    );
    const participants = step({
      kind: 'set_participants',
      target: { subject: { kind: 'subtasks' } },
      assignee: { kind: 'record', role: 'assignee' },
      coexecutors: { kind: 'users', userIds: [USER] },
      observers: { kind: 'record', role: 'creator' },
    });

    await made.runner.run(TX, [participants], made.ctx);

    expect(made.target.changeParticipants).toHaveBeenCalledWith(
      TX,
      'a',
      { assigneeId: USER, coexecutorIds: ['u2'], observerIds: [USER] },
      { actorId: 'bob' },
    );
  });

  it('источник ответственного пуст — отказ people_empty, записи не тронуты', async () => {
    const made = harness();
    made.target.resolvePeople.mockResolvedValue([]);
    const participants = step({
      kind: 'set_participants',
      target: { subject: { kind: 'subtasks' } },
      assignee: { kind: 'record', role: 'assignee' },
    });

    await expect(made.runner.run(TX, [participants], made.ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { step: '1', stepKind: 'set_participants', reason: 'people_empty' },
    });
    expect(made.target.changeParticipants).not.toHaveBeenCalled();
  });

  it('цель записи не умеет менять участников — отказ record_unsupported', async () => {
    const made = harness();
    made.target.changeParticipants = undefined as never;
    const participants = step({
      kind: 'set_participants',
      target: { subject: { kind: 'subtasks' } },
      assignee: { kind: 'users', userIds: [USER] },
    });

    await expect(made.runner.run(TX, [participants], made.ctx)).rejects.toMatchObject({
      details: { reason: 'record_unsupported', stepKind: 'set_participants' },
    });
  });

  it('«не менять» ни одной роли — записи выборки в отчёте, участники не тронуты', async () => {
    const made = harness();
    const participants = step({
      kind: 'set_participants',
      target: { subject: { kind: 'subtasks' } },
    });

    const report = await made.runner.run(TX, [participants], made.ctx);

    expect(report).toEqual([
      { step: '1', kind: 'set_participants', skipped: false, records: [{ kind: 'task', id: 'a' }] },
    ]);
    expect(made.target.changeParticipants).toHaveBeenCalledWith(
      TX,
      'a',
      { coexecutorIds: [], observerIds: [] },
      { actorId: 'bob' },
    );
  });
});

describe('StepRunner — связи шага (#634)', () => {
  it('«эта → выборка»: связь от хозяина, сам хозяин из выборки выпадает', async () => {
    const made = harness([record('t1'), record('a')]);
    const link = step({
      kind: 'link_records',
      target: { subject: { kind: 'folder_tasks' } },
      relation: 'blocks',
      direction: 'out',
    });

    await made.runner.run(TX, [link], made.ctx);

    expect(made.target.link).toHaveBeenCalledTimes(1);
    expect(made.target.link).toHaveBeenCalledWith(TX, 't1', 'a', 'blocks', { actorId: 'bob' });
  });

  it('«выборка → эта»: направление меняет стороны связи', async () => {
    const made = harness();
    const link = step({
      kind: 'link_records',
      target: { subject: { kind: 'folder_tasks' } },
      relation: 'relates',
      direction: 'in',
    });

    await made.runner.run(TX, [link], made.ctx);

    expect(made.target.link).toHaveBeenCalledWith(TX, 'a', 't1', 'relates', { actorId: 'bob' });
  });

  it('связывать можно только задачи: у папки-хозяина и у папки в выборке отказ', async () => {
    const folderHost = harness();
    const link = step({
      kind: 'link_records',
      target: { subject: { kind: 'folder_tasks' } },
      relation: 'relates',
      direction: 'out',
    });

    await expect(
      folderHost.runner.run(TX, [link], { ...folderHost.ctx, host: { kind: 'node', id: 'n1' } }),
    ).rejects.toMatchObject({
      details: { reason: 'record_unsupported', stepKind: 'link_records' },
    });

    const folderRecord = harness([record('n1', { kind: 'node' })]);
    await expect(folderRecord.runner.run(TX, [link], folderRecord.ctx)).rejects.toMatchObject({
      details: { reason: 'record_unsupported' },
    });
    expect(folderRecord.target.link).not.toHaveBeenCalled();
  });
});

describe('StepRunner — «для каждой записи» (#634)', () => {
  it('вложенный шаг идёт для каждой записи, его хозяин — запись цикла', async () => {
    const made = harness([record('a'), record('b')]);
    const loop = step({
      kind: 'for_each',
      target: { subject: { kind: 'subtasks' } },
      steps: [
        {
          kind: 'notify',
          recipients: [{ kind: 'users', userIds: [USER] }],
          text: { kind: 'text', text: 'Пора' },
        },
      ],
    });

    const report = await made.runner.run(TX, [loop], made.ctx);

    // Номер вложенного шага — от записи цикла: «1.1» у каждой.
    expect(report.map((entry) => entry.step)).toEqual(['1', '1.1', '1.1']);
    expect(made.events.emit).toHaveBeenCalledTimes(2);
    expect(made.events.emit).toHaveBeenNthCalledWith(
      2,
      TX,
      WORKFLOW_EVENTS.STEP_NOTICE,
      expect.objectContaining({ recordId: 'b', text: 'Пора' }),
      { actorId: 'bob', aggregateType: 'task', aggregateId: 'b' },
    );
  });

  it('запись цикла не задача, не письмо и не проект (например папка) — отказ record_unsupported', async () => {
    const made = harness([record('n1', { kind: 'node' })]);
    const loop = step({
      kind: 'for_each',
      target: { subject: { kind: 'project_tasks' } },
      steps: [],
    });

    await expect(made.runner.run(TX, [loop], made.ctx)).rejects.toMatchObject({
      details: { reason: 'record_unsupported', stepKind: 'for_each' },
    });
  });
});

describe('StepRunner — сообщение в чат (#634)', () => {
  it('сообщение в канал проекта: автор — нажавший, отметка источника', async () => {
    const made = harness();
    const message = step({
      kind: 'post_message',
      to: 'project_channel',
      text: { kind: 'text', text: 'Сделано' },
    });

    await made.runner.run(TX, [message], made.ctx);

    expect(made.events.emit).toHaveBeenCalledWith(
      TX,
      WORKFLOW_EVENTS.STEP_MESSAGE,
      expect.objectContaining({
        to: 'project_channel',
        recordKind: 'task',
        recordId: 't1',
        authorId: 'bob',
        text: 'Сделано',
      }),
      { actorId: 'bob', aggregateType: 'task', aggregateId: 't1' },
    );
  });

  it('пустой текст — события нет: сообщение без слов не пишется', async () => {
    const made = harness();
    const message = step({
      kind: 'post_message',
      to: 'record_chat',
      text: { kind: 'text', text: '   ' },
    });

    await made.runner.run(TX, [message], made.ctx);

    expect(made.events.emit).not.toHaveBeenCalled();
  });
});
