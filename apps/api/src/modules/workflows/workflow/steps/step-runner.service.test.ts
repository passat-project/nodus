import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  WORKFLOW_EVENTS,
  workflowStepSchema,
  type StepPeople,
  type WorkflowStep,
} from '@nodus/contracts';

import { AutomationContext } from '../../../../core/automation/automation-context.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type {
  ConditionHost,
  ConditionRecordData,
  ConditionSelection,
} from '../../../custom-fields/ports/condition-records.port.js';
import { StepRunner, type StepOwner, type StepRunContext } from './step-runner.service.js';

/** Исполнитель шагов кнопок (#634): порядок, условия «если», выборки, отказы
 *  с номером шага и отметка источника для событий. */

const TX = { tx: true } as never;
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const OTHER_TYPE = '00000000-0000-4000-8000-0000000000a2';
const TRANSITION = '00000000-0000-4000-8000-0000000000b1';
const STAGE = '00000000-0000-4000-8000-0000000000c1';
const HOST: ConditionHost = { kind: 'task', id: 't1' };
const ACTOR: WorkflowActor = { id: 'bob', permissions: [] };
const OWNER: StepOwner = {
  kind: 'button',
  buttonKind: 'action',
  id: 'act',
  name: 'Запросить уточнение',
};

const step = (raw: Record<string, unknown>): WorkflowStep => workflowStepSchema.parse(raw);

const record = (id: string, extra: Partial<ConditionRecordData> = {}): ConditionRecordData => ({
  kind: 'task',
  id,
  name: `Задача ${id}`,
  typeId: TYPE,
  stageId: STAGE,
  values: {},
  projectId: null,
  parentId: null,
  nodeId: null,
  ...extra,
});

const setFields = (field = 'priority') =>
  step({
    kind: 'set_fields',
    target: { subject: { kind: 'self' } },
    writes: [{ field, value: { kind: 'value', value: 'high' } }],
  });

function harness(selection: ConditionSelection = { records: [record('a')], overflowed: false }) {
  const target = {
    recordKind: 'task',
    writeFields: vi.fn<
      (tx: unknown, recordId: string, values: unknown, by: unknown) => Promise<void>
    >(async () => undefined),
    changeParticipants: vi.fn(async () => undefined),
    link: vi.fn(async () => undefined),
    resolvePeople: vi.fn<(tx: unknown, recordId: string, source: StepPeople) => Promise<string[]>>(
      async () => ['u1'],
    ),
  };
  const runtime = {
    conditionPasses: vi.fn(async () => true),
    validatorReason: vi.fn(async () => null),
    matching: vi.fn(async () => selection),
    isClosed: vi.fn<(entry: ConditionRecordData) => Promise<boolean>>(async () => false),
    visibleOf: vi.fn(
      async (records: readonly ConditionRecordData[]) => new Set(records.map((entry) => entry.id)),
    ),
  };
  const conditions = { runtime: vi.fn(async () => runtime) };
  const targets = { find: vi.fn((kind: string) => (kind === 'task' ? target : null)) };
  const events = { emit: vi.fn(async () => undefined) };
  const cells = { evaluate: vi.fn(async () => ({ value: 'ok', error: null })) };
  const registry = { definitions: vi.fn(async () => []) };
  const runner = new StepRunner(
    conditions as never,
    targets as never,
    events as never,
    cells as never,
    registry as never,
  );
  const transition = vi.fn(async () => undefined);
  const ctx: StepRunContext = { host: HOST, actor: ACTOR, owner: OWNER, depth: 0, transition };
  return { runner, target, runtime, conditions, targets, events, cells, registry, transition, ctx };
}

describe('StepRunner — шаги кнопки (#634)', () => {
  it('шаг с ложным условием «если» пропускается, остальные выполняются', async () => {
    const { runner, runtime, target, ctx } = harness();
    runtime.conditionPasses.mockResolvedValue(false);
    const conditional = step({
      kind: 'set_fields',
      condition: {
        kind: 'records',
        query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
      },
      target: { subject: { kind: 'self' } },
      writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
    });

    const report = await runner.run(TX, [conditional, setFields()], ctx);

    expect(report).toEqual([
      { step: '1', kind: 'set_fields', skipped: true, records: [] },
      { step: '2', kind: 'set_fields', skipped: false, records: [{ kind: 'task', id: 'a' }] },
    ]);
    expect(target.writeFields).toHaveBeenCalledTimes(1);
  });

  it('set_fields пишет поля каждой записи выборки от имени системы', async () => {
    const { runner, target, ctx } = harness({
      records: [record('a'), record('b')],
      overflowed: false,
    });

    await runner.run(TX, [setFields()], ctx);

    expect(target.writeFields).toHaveBeenCalledTimes(2);
    expect(target.writeFields).toHaveBeenCalledWith(
      TX,
      'a',
      { priority: 'high' },
      { actorId: 'bob' },
    );
    expect(target.writeFields).toHaveBeenCalledWith(
      TX,
      'b',
      { priority: 'high' },
      { actorId: 'bob' },
    );
  });

  it('выборка больше STEP_LIMITS.records — отказ too_many_records', async () => {
    const { runner, target, ctx } = harness({
      records: Array.from({ length: 101 }, (_unused, index) => record(`r${index}`)),
      overflowed: false,
    });

    await expect(runner.run(TX, [setFields()], ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { reason: 'too_many_records' },
    });
    expect(target.writeFields).not.toHaveBeenCalled();
  });

  it('ошибка цели на третьем шаге — WORKFLOW_STEP_FAILED с номером шага', async () => {
    const { runner, target, ctx } = harness();
    target.writeFields
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new DomainException(ErrorCode.VALIDATION_FAILED, 'поле закреплено'));

    await expect(
      runner.run(TX, [setFields('priority'), setFields(), setFields()], ctx),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { step: '3', stepKind: 'set_fields', reason: 'field_invalid' },
    });
  });

  it('невидимая нажавшему запись в причине не называется', async () => {
    const { runner, target, runtime, ctx } = harness();
    runtime.visibleOf.mockResolvedValue(new Set<string>());
    target.writeFields.mockRejectedValueOnce(
      new DomainException(ErrorCode.VALIDATION_FAILED, 'поле закреплено'),
    );

    await expect(runner.run(TX, [setFields()], ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { record: null, hiddenRecord: true },
    });
  });

  it('перевод пропускает закрытые записи и записи другого типа', async () => {
    const { runner, runtime, transition, ctx } = harness({
      records: [record('mine'), record('foreign', { typeId: OTHER_TYPE }), record('closed')],
      overflowed: false,
    });
    runtime.isClosed.mockImplementation(async (entry) => entry.id === 'closed');
    const move = step({
      kind: 'transition',
      target: { subject: { kind: 'subtasks' } },
      to: { kind: 'button', typeId: TYPE, transitionId: TRANSITION },
    });

    await runner.run(TX, [move], ctx);

    expect(transition).toHaveBeenCalledTimes(1);
    expect(transition).toHaveBeenCalledWith(
      TX,
      { kind: 'task', id: 'mine' },
      { transitionId: TRANSITION },
      { depth: 1, runSteps: false },
    );
  });

  it('уведомление шлёт уникальным получателям с отметкой источника', async () => {
    const { runner, target, events, ctx } = harness();
    target.resolvePeople.mockImplementation(async (...args) => {
      const source = args[2];
      return source.kind === 'record' && source.role === 'creator' ? ['u1', 'u2'] : ['u2', 'u3'];
    });
    const notify = step({
      kind: 'notify',
      recipients: [
        { kind: 'record', role: 'creator' },
        { kind: 'record', role: 'assignee' },
      ],
      text: { kind: 'text', text: 'Готово' },
    });

    await runner.run(TX, [notify], ctx);

    expect(events.emit).toHaveBeenCalledWith(
      TX,
      WORKFLOW_EVENTS.STEP_NOTICE,
      {
        recordKind: 'task',
        recordId: 't1',
        recipientIds: ['u1', 'u2', 'u3'],
        text: 'Готово',
        via: {
          kind: 'step',
          buttonKind: 'action',
          buttonId: 'act',
          buttonName: 'Запросить уточнение',
          sourceKind: 'task',
          sourceId: 't1',
          actorId: 'bob',
          cascade: false,
        },
      },
      { actorId: 'bob', aggregateType: 'task', aggregateId: 't1' },
    );
  });

  it('запись шага идёт внутри AutomationContext — писатели владельцев видят via', async () => {
    const { runner, target, ctx } = harness();
    let seen: ReturnType<typeof AutomationContext.current>;
    target.writeFields.mockImplementation(async () => {
      seen = AutomationContext.current();
    });

    await runner.run(TX, [setFields()], ctx);

    expect(seen).toMatchObject({
      kind: 'step',
      buttonKind: 'action',
      buttonId: 'act',
      buttonName: 'Запросить уточнение',
      actorId: 'bob',
      cascade: false,
    });
    // Вне шага контекста нет — отметка не протекает в остальную транзакцию.
    expect(AutomationContext.current()).toBeUndefined();
  });

  it('глубина каскада больше STEP_LIMITS.cascadeDepth — отказ cascade_too_deep', async () => {
    const { runner, target, ctx } = harness();

    await expect(runner.run(TX, [setFields()], { ...ctx, depth: 4 })).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { reason: 'cascade_too_deep' },
    });
    expect(target.writeFields).not.toHaveBeenCalled();
  });
});
