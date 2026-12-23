/* eslint-disable nodus-internal/max-lines-warn -- исполнитель шагов (#634): порядок, условия «если», выборки, люди источников и отказы — один сценарий нажатия */
import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  STEP_LIMITS,
  WORKFLOW_EVENTS,
  workflowStepSchema,
  type StepPeople,
  type WorkflowStep,
} from '@nodus/contracts';

import { Prisma } from '../../../../generated/prisma/client.js';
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
const USER = '00000000-0000-4000-8000-0000000000d1';
const OTHER_USER = '00000000-0000-4000-8000-0000000000d2';
const PROJECT = '00000000-0000-4000-8000-0000000000e1';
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
    { create: vi.fn(), openOrigins: vi.fn(async () => []) } as never,
    { findById: vi.fn(async () => null) } as never,
    { options: vi.fn(async () => []) } as never,
    // Каталог типов (#463): форма создания типа шаблона.
    { typeById: vi.fn(async () => null) } as never,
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
      expect.objectContaining({
        depth: 1,
        runSteps: false,
        budget: expect.objectContaining({ opsRemaining: expect.any(Number) }),
        sharedCache: expect.objectContaining({ typeStages: expect.any(Map) }),
      }),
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

  it('«Сотрудники» разворачивает цель записи: уволенные не получают уведомление', async () => {
    const { runner, target, events, ctx } = harness();
    // Цель отбрасывает неактивных (TaskStepTarget/LetterStepTarget): шаг не
    // должен рассылать по «сырому» списку из настройки (аудит #634).
    target.resolvePeople.mockResolvedValueOnce([USER]);
    const notify = step({
      kind: 'notify',
      recipients: [{ kind: 'users', userIds: [USER, OTHER_USER] }],
      text: { kind: 'text', text: 'Готово' },
    });

    await runner.run(TX, [notify], ctx);

    expect(target.resolvePeople).toHaveBeenCalledWith(TX, 't1', {
      kind: 'users',
      userIds: [USER, OTHER_USER],
    });
    expect(events.emit).toHaveBeenCalledWith(
      TX,
      WORKFLOW_EVENTS.STEP_NOTICE,
      expect.objectContaining({ recipientIds: [USER] }),
      expect.anything(),
    );
  });

  it('цели записи нет — источники людей пусты (никому не шлём)', async () => {
    const { runner, targets, events, ctx } = harness();
    targets.find.mockReturnValue(null);
    const notify = step({
      kind: 'notify',
      recipients: [{ kind: 'users', userIds: [USER] }],
      text: { kind: 'text', text: 'Готово' },
    });

    await runner.run(TX, [notify], ctx);

    expect(events.emit).not.toHaveBeenCalled();
  });

  it('получателей больше STEP_LIMITS.people — отказ too_many_records, не усечение', async () => {
    const { runner, target, events, ctx } = harness();
    target.resolvePeople.mockResolvedValueOnce(
      Array.from({ length: STEP_LIMITS.people + 1 }, (_unused, index) => `u${index}`),
    );
    const notify = step({
      kind: 'notify',
      recipients: [{ kind: 'users', userIds: [USER] }],
      text: { kind: 'text', text: 'Готово' },
    });

    await expect(runner.run(TX, [notify], ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { step: '1', stepKind: 'notify', reason: 'too_many_records' },
    });
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('срок не ISO-момент — отказ field_invalid, писатель не тронут', async () => {
    const { runner, target, ctx } = harness();
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'self' } },
      writes: [{ field: 'deadline', value: { kind: 'value', value: 'завтра' } }],
    });

    await expect(runner.run(TX, [write], ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { step: '1', stepKind: 'set_fields', reason: 'field_invalid' },
    });
    expect(target.writeFields).not.toHaveBeenCalled();
  });

  it('приоритет вне словаря задачи — отказ field_invalid', async () => {
    const { runner, target, ctx } = harness();
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'self' } },
      writes: [{ field: 'priority', value: { kind: 'value', value: 'срочно' } }],
    });

    await expect(runner.run(TX, [write], ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { reason: 'field_invalid' },
    });
    expect(target.writeFields).not.toHaveBeenCalled();
  });

  it('срок ISO-моментом и приоритет словарём пишутся в цель', async () => {
    const { runner, target, ctx } = harness();
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'self' } },
      writes: [
        { field: 'deadline', value: { kind: 'value', value: '2026-11-20T10:00:00.000Z' } },
        { field: 'priority', value: { kind: 'value', value: 'urgent' } },
      ],
    });

    await runner.run(TX, [write], ctx);

    expect(target.writeFields).toHaveBeenCalledWith(
      TX,
      'a',
      { deadline: '2026-11-20T10:00:00.000Z', priority: 'urgent' },
      { actorId: 'bob' },
    );
  });

  it('Prisma-валидация записи — field_invalid; прочие ошибки не глотаются', async () => {
    const { runner, target, ctx } = harness();
    target.writeFields.mockRejectedValueOnce(
      new Prisma.PrismaClientValidationError('bad value', { clientVersion: 'test' }),
    );
    await expect(runner.run(TX, [setFields()], ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { reason: 'field_invalid' },
    });

    const boom = new Error('boom');
    target.writeFields.mockRejectedValueOnce(boom);
    await expect(runner.run(TX, [setFields()], ctx)).rejects.toBe(boom);
  });

  it('хозяин-папка: set_fields меняет поля папки её целью (#448)', async () => {
    const folder = record('n1', { kind: 'node', projectId: PROJECT });
    const made = harness({ records: [folder], overflowed: false });
    const folderTarget = { recordKind: 'node', writeFields: vi.fn(async () => undefined) };
    made.targets.find.mockImplementation((kind: string) =>
      kind === 'node' ? (folderTarget as never) : null,
    );
    const ctx: StepRunContext = { ...made.ctx, host: { kind: 'node', id: 'n1' } };

    const report = await made.runner.run(TX, [setFields()], ctx);

    expect(report).toEqual([
      { step: '1', kind: 'set_fields', skipped: false, records: [{ kind: 'node', id: 'n1' }] },
    ]);
    expect(folderTarget.writeFields).toHaveBeenCalledWith(
      TX,
      'n1',
      { priority: 'high' },
      { actorId: ACTOR.id },
    );
  });

  it('уведомить у папки-хозяина — отказ record_unsupported, событий нет (#448)', async () => {
    const { runner, events, ctx } = harness();
    const notify = step({
      kind: 'notify',
      recipients: [{ kind: 'users', userIds: [USER] }],
      text: { kind: 'text', text: 'Готово' },
    });

    await expect(
      runner.run(TX, [notify], { ...ctx, host: { kind: 'node', id: 'n1' } }),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { step: '1', stepKind: 'notify', reason: 'record_unsupported' },
    });
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('написать в чат у папки-хозяина — отказ record_unsupported (#448)', async () => {
    const { runner, events, ctx } = harness();
    const write = step({
      kind: 'post_message',
      to: 'record_chat',
      text: { kind: 'text', text: 'Готово' },
    });

    await expect(
      runner.run(TX, [write], { ...ctx, host: { kind: 'node', id: 'n1' } }),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { step: '1', stepKind: 'post_message', reason: 'record_unsupported' },
    });
    expect(events.emit).not.toHaveBeenCalled();
  });
});
