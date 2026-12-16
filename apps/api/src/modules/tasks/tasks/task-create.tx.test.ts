import type { CreationForm, ProcessType } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createTaskInTx, type TaskCreateDeps, type TaskCreatePlan } from './task-create.tx.js';

const USER = '11111111-1111-4111-8111-111111111111';
const TYPE_ID = '22222222-2222-4222-8222-222222222222';
const STAGE_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = '44444444-4444-4444-8444-444444444444';

/** Собирает минимальный стенд транзакции создания задачи для проверки автоназвания. */
function makeHarness(creationForm: CreationForm, evaluatedTitle: string | null = null) {
  const createdRow = {
    id: TASK_ID,
    number: 482,
    title: 'Переработка',
    typeId: TYPE_ID,
    workflowId: 'wf-1',
    stageId: STAGE_ID,
    systemState: 'backlog',
    creatorId: USER,
    assigneeId: USER,
    projectId: null,
    parentId: null,
    nodeId: null,
    deadline: null,
    createdAt: new Date('2026-12-03T10:00:00.000Z'),
    confidential: false,
    priority: 'normal',
    description: '',
    customFields: {},
  };
  const updateFields = vi.fn().mockResolvedValue(undefined);
  const evaluateTitle = vi.fn().mockResolvedValue(evaluatedTitle);
  const emit = vi.fn().mockResolvedValue(undefined);
  const deps: TaskCreateDeps = {
    repo: {
      stageKeyAt: vi.fn().mockResolvedValue('a0'),
      create: vi.fn().mockResolvedValue(createdRow),
      updateFields,
      findWithParticipants: vi.fn().mockResolvedValue(null),
    } as never,
    checklist: { createInitial: vi.fn().mockResolvedValue(undefined) } as never,
    registry: { prepareCreate: vi.fn().mockResolvedValue({ f1: 'v1' }) } as never,
    numbers: {
      planOnCreate: vi.fn().mockResolvedValue({
        ok: true,
        issue: vi.fn().mockResolvedValue({ cfCounter: 'ПЕР-2026-014' }),
      }),
    } as never,
    press: { ensureForStage: vi.fn().mockResolvedValue(undefined) } as never,
    projects: { numberContext: vi.fn().mockResolvedValue({ projects: [], nodes: [] }) } as never,
    policy: {
      assertComplete: vi.fn(),
      assertDatesNotInPast: vi.fn(),
    } as never,
    titleEvaluator: { evaluateTitle },
    events: { emit } as never,
  };
  const type: ProcessType = {
    id: TYPE_ID,
    code: 'overtime',
    name: 'Переработка',
    category: 'task',
    workflowId: 'wf-1',
    creationForm,
  } as ProcessType;
  const plan: TaskCreatePlan = {
    authorId: USER,
    actor: { id: USER, permissions: [] },
    type,
    body: { title: '' },
    assigneeId: USER,
    participants: [],
    fieldLocks: {},
    initial: {
      id: STAGE_ID,
      name: 'На согласовании',
      systemState: 'backlog',
      outcome: null,
    } as never,
    requested: null,
    targetIsInitial: true,
    assertProjectVisible: true,
  };
  return { deps, plan, updateFields, evaluateTitle, emit };
}

describe('createTaskInTx: автогенерация названия при hideTitle (#437)', () => {
  it('вычисляет titleFormula после выдачи счётчиков и пишет итоговое название в строку и событие', async () => {
    const { deps, plan, updateFields, evaluateTitle, emit } = makeHarness(
      {
        fields: [],
        chips: [],
        hideTitle: true,
        titleFormula: { kind: 'literal', value: 'Переработка — Иванов А.С.' },
      },
      'ПЕР-2026-014 — Иванов А.С.',
    );

    const task = await createTaskInTx(deps, {} as never, plan);

    expect(evaluateTitle).toHaveBeenCalledOnce();
    const arg = evaluateTitle.mock.calls[0]![0];
    expect(arg.hostData.values).toEqual({ f1: 'v1', cfCounter: 'ПЕР-2026-014' });
    expect(arg.hostData.system.number).toBe(482);
    expect(updateFields).toHaveBeenCalledWith(expect.anything(), TASK_ID, {
      customFields: { f1: 'v1', cfCounter: 'ПЕР-2026-014' },
      title: 'ПЕР-2026-014 — Иванов А.С.',
    });
    expect(task.title).toBe('ПЕР-2026-014 — Иванов А.С.');
    expect(emit.mock.calls[0]![2]).toMatchObject({ title: 'ПЕР-2026-014 — Иванов А.С.' });
  });

  it('без формулы или при пустом результате подставляет фолбэк «Тип №номер»', async () => {
    const { deps, plan, updateFields, evaluateTitle } = makeHarness(
      { fields: [], chips: [], hideTitle: true },
      null,
    );

    const task = await createTaskInTx(deps, {} as never, plan);

    expect(evaluateTitle).not.toHaveBeenCalled();
    expect(updateFields).toHaveBeenCalledWith(expect.anything(), TASK_ID, {
      customFields: { f1: 'v1', cfCounter: 'ПЕР-2026-014' },
      title: 'Переработка №482',
    });
    expect(task.title).toBe('Переработка №482');
  });

  it('для пользовательской двери при hideTitle=true игнорирует присланный клиентом title (I8)', async () => {
    const { deps, plan, updateFields } = makeHarness(
      {
        fields: [],
        chips: [],
        hideTitle: true,
        titleFormula: { kind: 'literal', value: 'Авто' },
      },
      'Переработка — Иванов А.С.',
    );
    plan.body = { title: 'Самовольный заголовок клиента' };

    const task = await createTaskInTx(deps, {} as never, plan);

    expect(updateFields).toHaveBeenCalledWith(expect.anything(), TASK_ID, {
      customFields: { f1: 'v1', cfCounter: 'ПЕР-2026-014' },
      title: 'Переработка — Иванов А.С.',
    });
    expect(task.title).toBe('Переработка — Иванов А.С.');
  });

  it('при targetIsInitial вычисляет deciderIds с актуальными withNumbers и roleActionUserIds из holders (#1616)', async () => {
    const { deps, plan, emit } = makeHarness({ fields: [], chips: [], hideTitle: false }, null);
    const idsForStage = vi.fn().mockResolvedValue(['u-cfo']);
    const recompute = vi.fn().mockResolvedValue({ added: ['u-cfo', 'u-assignee'], removed: [] });
    deps.deciders = { idsForStage } as never;
    deps.holders = { recompute } as never;

    await createTaskInTx(deps, {} as never, plan);

    // В idsForStage должны попасть обновлённые customFields (включая выданный счётчик cfCounter).
    expect(idsForStage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        customFields: { f1: 'v1', cfCounter: 'ПЕР-2026-014' },
      }),
      expect.objectContaining({ id: STAGE_ID }),
    );
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      'task.created',
      expect.objectContaining({
        deciderIds: ['u-cfo'],
        roleActionUserIds: ['u-assignee'],
      }),
      expect.anything(),
    );
  });
});
