import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  STEP_LIMITS,
  WORKFLOW_EVENTS,
  workflowStepSchema,
  type WorkflowStep,
} from '@nodus/contracts';

import { AutomationContext } from '../../../../core/automation/automation-context.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type {
  ConditionHost,
  ConditionRecordData,
} from '../../../custom-fields/ports/condition-records.port.js';
import { StepRunner, type StepOwner, type StepRunContext } from './step-runner.service.js';

/** Шаги каталога (#634): значения и тексты формулой, отметка источника
 *  правила и отказы общей обвязки (цель записи, происхождение). */

const TX = { tx: true } as never;
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const FIELD = '00000000-0000-4000-8000-0000000000f1';
const USER = '00000000-0000-4000-8000-0000000000d1';
const HOST: ConditionHost = { kind: 'task', id: 't1' };
const ACTOR: WorkflowActor = { id: 'bob', permissions: [] };
const BUTTON: StepOwner = { kind: 'button', buttonKind: 'action', id: 'act', name: 'Разослать' };
const RULE: StepOwner = { kind: 'rule', id: 'r1', name: 'Напомнить о сроке' };

const step = (raw: Record<string, unknown>): WorkflowStep => workflowStepSchema.parse(raw);
const formula = { kind: 'literal', value: 'x' };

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
    resolvePeople: vi.fn(async () => [USER]),
  };
  const runtime = {
    conditionPasses: vi.fn(async () => true),
    matching: vi.fn(async () => ({ records, overflowed: false })),
    isClosed: vi.fn(async () => false),
    visibleOf: vi.fn(
      async (list: readonly ConditionRecordData[]) => new Set(list.map((r) => r.id)),
    ),
  };
  const targets = { find: vi.fn((kind: string) => (kind === 'task' ? target : null)) };
  const events = {
    emit: vi.fn<
      (
        tx: unknown,
        event: string,
        payload: Record<string, unknown>,
        meta: unknown,
      ) => Promise<undefined>
    >(async () => undefined),
  };
  const cells = { evaluate: vi.fn(async () => ({ value: 'К-12', error: null })) };
  const registry = { definitions: vi.fn(async () => [{ id: FIELD, type: 'text' }]) };
  const runner = new StepRunner(
    { runtime: vi.fn(async () => runtime) } as never,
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
  const ctx: StepRunContext = { host: HOST, actor: ACTOR, owner: BUTTON, depth: 0, transition };
  return { runner, target, targets, events, cells, registry, transition, ctx };
}

describe('StepRunner — значения шага (#634)', () => {
  it('формула считается по записи-хозяину и пишется в атрибут', async () => {
    const made = harness();
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'self' } },
      writes: [{ field: `cf.${FIELD}`, value: { kind: 'formula', formula } }],
    });

    await made.runner.run(TX, [write], made.ctx);

    expect(made.cells.evaluate).toHaveBeenCalledWith('task', 't1', formula, {
      actor: ACTOR,
      tx: TX,
      fieldId: FIELD,
      fieldType: 'text',
    });
    expect(made.target.writeFields).toHaveBeenCalledWith(
      TX,
      'a',
      { customFields: { [FIELD]: 'К-12' } },
      { actorId: 'bob' },
    );
  });

  it('удалённый атрибут в шаге пропускается без падения 422 (BIZ-14)', async () => {
    const made = harness();
    const deletedFieldId = '00000000-0000-4000-8000-0000000000ff';
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'self' } },
      writes: [
        { field: `cf.${deletedFieldId}`, value: { kind: 'value', value: 'устаревшее' } },
        { field: `cf.${FIELD}`, value: { kind: 'value', value: 'живое' } },
      ],
    });

    await made.runner.run(TX, [write], made.ctx);

    expect(made.target.writeFields).toHaveBeenCalledWith(
      TX,
      'a',
      { customFields: { [FIELD]: 'живое' } },
      { actorId: 'bob' },
    );
  });

  it('формула не посчиталась — отказ formula_error, писатель не тронут', async () => {
    const made = harness();
    made.cells.evaluate.mockResolvedValue({ value: null, error: 'boom' } as never);
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'self' } },
      writes: [{ field: `cf.${FIELD}`, value: { kind: 'formula', formula } }],
    });

    await expect(made.runner.run(TX, [write], made.ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { step: '1', stepKind: 'set_fields', reason: 'formula_error' },
    });
    expect(made.target.writeFields).not.toHaveBeenCalled();
  });

  it('«Не трогать запись, из-за которой сработало»: хозяин выпадает из выборки', async () => {
    const made = harness([record('t1'), record('a')]);
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'subtasks' }, excludeHost: true },
      writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
    });

    await made.runner.run(TX, [write], made.ctx);

    expect(made.target.writeFields).toHaveBeenCalledTimes(1);
    expect(made.target.writeFields).toHaveBeenCalledWith(
      TX,
      'a',
      { priority: 'high' },
      { actorId: 'bob' },
    );
  });

  it('цель записи не знает вид выборки — отказ record_unsupported', async () => {
    const made = harness([record('p1', { kind: 'project' })]);
    made.targets.find.mockReturnValue(null);
    const write = step({
      kind: 'set_fields',
      target: { subject: { kind: 'project_tasks' } },
      writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
    });

    await expect(made.runner.run(TX, [write], made.ctx)).rejects.toMatchObject({
      details: { reason: 'record_unsupported', stepKind: 'set_fields' },
    });
  });
});

describe('StepRunner — причины отказа цели (#634)', () => {
  const write = () =>
    step({
      kind: 'set_fields',
      target: { subject: { kind: 'self' } },
      writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
    });

  it('код ошибки цели переводится в причину шага', async () => {
    const cases = [
      [ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED, 'no_transition'],
      [ErrorCode.WORKFLOW_TRANSITION_BLOCKED, 'blocked'],
      [ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID, 'window_incomplete'],
      [ErrorCode.FORMULA_CELL_LOCKED, 'field_invalid'],
      // Незнакомый код — запасная причина шага, а не голая ошибка цели.
      [ErrorCode.NOT_FOUND, 'field_invalid'],
    ] as const;

    for (const [code, reason] of cases) {
      const made = harness();
      made.target.writeFields.mockRejectedValueOnce(new DomainException(code, 'нет'));
      await expect(made.runner.run(TX, [write()], made.ctx)).rejects.toMatchObject({
        details: { step: '1', reason },
      });
    }
  });

  it('видимой записи причина цели называет подписи проверок', async () => {
    const made = harness();
    made.target.writeFields.mockRejectedValueOnce(
      new DomainException(ErrorCode.WORKFLOW_TRANSITION_BLOCKED, 'нет', {
        reasons: [{ title: 'Нет прав на поле' }],
      }),
    );

    await expect(made.runner.run(TX, [write()], made.ctx)).rejects.toMatchObject({
      details: { reason: 'blocked', detail: 'Нет прав на поле', record: { id: 'a' } },
    });
  });
});

describe('StepRunner — тексты формулой (#634)', () => {
  const notify = (text: Record<string, unknown>) =>
    step({ kind: 'notify', recipients: [{ kind: 'users', userIds: [USER] }], text });

  it('текст формулы обрезается пробелами и потолком длины', async () => {
    const made = harness();
    made.cells.evaluate.mockResolvedValue({
      value: `  ${'а'.repeat(STEP_LIMITS.text + 10)}  `,
      error: null,
    } as never);

    await made.runner.run(TX, [notify({ kind: 'formula', formula })], made.ctx);

    const text = made.events.emit.mock.calls[0]?.[2]['text'] as string;
    expect(text).toHaveLength(STEP_LIMITS.text);
    expect(text.startsWith(' ')).toBe(false);
  });

  it('текст формулы не посчитался — отказ formula_error', async () => {
    const made = harness();
    made.cells.evaluate.mockResolvedValue({ value: null, error: 'boom' } as never);

    await expect(
      made.runner.run(TX, [notify({ kind: 'formula', formula })], made.ctx),
    ).rejects.toMatchObject({ details: { reason: 'formula_error', stepKind: 'notify' } });
    expect(made.events.emit).not.toHaveBeenCalled();
  });

  it('пустой текст формулы — события нет', async () => {
    const made = harness();
    made.cells.evaluate.mockResolvedValue({ value: null, error: null } as never);

    await made.runner.run(TX, [notify({ kind: 'formula', formula })], made.ctx);

    expect(made.events.emit).not.toHaveBeenCalled();
  });
});

describe('StepRunner — отметка источника (#634, #448)', () => {
  it('правило: источник — правило, цепочка передаётся дальше', async () => {
    const made = harness();
    const notify = step({
      kind: 'notify',
      recipients: [{ kind: 'users', userIds: [USER] }],
      text: { kind: 'text', text: 'Пора' },
    });

    await made.runner.run(TX, [notify], { ...made.ctx, owner: RULE, chain: 2 });

    expect(made.events.emit).toHaveBeenCalledWith(
      TX,
      WORKFLOW_EVENTS.STEP_NOTICE,
      expect.objectContaining({
        via: {
          kind: 'rule',
          ruleId: 'r1',
          ruleName: 'Напомнить о сроке',
          sourceKind: 'task',
          sourceId: 't1',
          cascade: false,
          chain: 2,
        },
      }),
      expect.anything(),
    );
  });

  it('«запускать шаги кнопки цели»: каскад отмечен в источнике перевода', async () => {
    const made = harness();
    let seen: ReturnType<typeof AutomationContext.current>;
    made.transition.mockImplementation(async () => {
      seen = AutomationContext.current();
    });
    const move = step({
      kind: 'transition',
      target: { subject: { kind: 'subtasks' } },
      to: { kind: 'outcome', outcome: 'success' },
      runTargetSteps: true,
    });

    await made.runner.run(TX, [move], { ...made.ctx, chain: 2 });

    expect(seen).toMatchObject({ kind: 'step', cascade: true, buttonId: 'act', chain: 2 });
  });

  it('перевод папки — отказ record_unsupported', async () => {
    const made = harness([record('n1', { kind: 'node' })]);
    const move = step({
      kind: 'transition',
      target: { subject: { kind: 'project_folders' } },
      to: { kind: 'outcome', outcome: 'success' },
    });

    await expect(made.runner.run(TX, [move], made.ctx)).rejects.toMatchObject({
      details: { reason: 'record_unsupported', stepKind: 'transition' },
    });
    expect(made.transition).not.toHaveBeenCalled();
  });

  it('«создать задачи» без шаблона — отказ template_missing', async () => {
    const made = harness();
    const create = step({
      kind: 'create_tasks',
      id: 'step-create',
      templateId: '',
      place: { kind: 'same_folder' },
      mode: { kind: 'single' },
    });

    await expect(made.runner.run(TX, [create], made.ctx)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: { reason: 'template_missing', stepKind: 'create_tasks' },
    });
  });
});
