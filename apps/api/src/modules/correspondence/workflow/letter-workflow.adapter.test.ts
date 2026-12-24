/* eslint-disable nodus-internal/max-lines-warn -- #463 расширил реестр одной ответственности; разрез — долг #785 */
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { LetterWorkflowAdapter } from './letter-workflow.adapter.js';

const LETTER = '00000000-0000-4000-8000-000000000401';
const ACTOR = '00000000-0000-4000-8000-000000000402';
const TYPE = '00000000-0000-4000-8000-000000000403';
const EXECUTOR = '00000000-0000-4000-8000-000000000404';
const ADDRESSEE = '00000000-0000-4000-8000-000000000405';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: LETTER,
    typeId: TYPE,
    workflowId: 'wf-letter',
    stageId: 'stage-new',
    systemState: 'backlog',
    direction: 'incoming',
    registeredAt: null,
    regNumber: null,
    addresseeId: null,
    registrarId: null,
    executorId: null,
    resolverId: null,
    resolution: null,
    projectId: null,
    responseDeadline: null,
    createdBy: 'someone',
    customFields: {},
    ...overrides,
  };
}

function setup(
  overrides: Record<string, unknown> = {},
  participants: { userId: string; role: string }[] = [],
) {
  const letters = {
    lock: vi.fn(async () => void 0),
    findDetailById: vi.fn<(id: string, tx?: unknown) => Promise<Record<string, unknown> | null>>(
      async () => row(overrides),
    ),
    participants: vi.fn(async () => participants),
    countByStages: vi.fn(async () => ({ 'stage-new': 2 })),
    restateStage: vi.fn(async () => 1),
    byStagePage: vi.fn<
      (from: string, afterId: string | null, limit: number) => Promise<{ id: string }[]>
    >(async () => []),
    update: vi.fn(async () => void 0),
  };
  const applier = {
    apply: vi.fn(async () => ({ fields: {}, timeEntryId: null, result: null })),
  };
  const events = { emit: vi.fn(async () => void 0) };
  const resolution = { apply: vi.fn(async () => void 0) };
  const profiles = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
  const fields = {
    lockedFieldIds: vi.fn(async () => new Set<string>()),
    applyFormulaValues: vi.fn(
      async (): Promise<{ fieldId: string; from: unknown; to: unknown }[]> => [],
    ),
    applyValues: vi.fn(async (): Promise<{ fieldId: string; from: unknown; to: unknown }[]> => []),
  };
  // Сбор отметок «Кнопку жмут несколько» (#463): цикл живёт в движке —
  // адаптер спрашивает порт (кнопка актора и открытый раунд).
  const press = {
    submittableTransitionIds: vi.fn(async () => new Set<string>()),
    hasOpenRound: vi.fn(async () => false),
    viewForRecord: vi.fn(async () => null),
    ensureForStage: vi.fn(async () => ({
      transitionId: null,
      roundStarted: false,
      emptySources: false,
    })),
  };
  const mover = { apply: vi.fn(async () => void 0) };
  const tx = { run: vi.fn(async (cb: (t: string) => unknown) => cb('tx')) };
  const adapter = new LetterWorkflowAdapter(
    letters as never,
    applier as never,
    mover as never,
    tx as never,
    { definitions: vi.fn(async () => [{ id: 'cf-1' }]) } as never,
    {
      rolesIn: vi.fn(async () => ({})),
      numberContext: vi.fn(async () => ({
        projects: [
          {
            id: 'project',
            name: 'Дом',
            typeId: 'pt',
            portfolioId: 'pf',
            values: { f: 'П-1' },
            createdAt: new Date('2026-01-01T00:00:00Z'),
          },
        ],
        nodes: [],
      })),
    } as never,
    events as never,
    resolution as never,
    fields as never,
    profiles as never,
    press as never,
  );
  return { adapter, letters, events, applier, resolution, fields, press, mover, tx, profiles };
}

const actor = { id: ACTOR, permissions: [] };

describe('адаптер письма (#55, Р6)', () => {
  it('роли: регистратор, адресат, участник; автор — только у исходящего', async () => {
    const incoming = setup(
      { registrarId: ACTOR, addresseeId: ACTOR, direction: 'incoming', createdBy: ACTOR },
      [{ userId: ACTOR, role: 'participant' }],
    );
    const subject = await incoming.adapter.subject({} as never, LETTER, actor);
    expect([...subject.roles].sort()).toEqual(['addressee', 'participant', 'registrar']);
    expect(subject).toMatchObject({
      workflowId: 'wf-letter',
      typeId: TYPE,
      stageId: 'stage-new',
      bypassConditions: false,
      canOverrideGates: false,
      actsWithoutConditions: false,
    });
    expect([...subject.facts.activeCustomFieldIds]).toEqual(['cf-1']);

    const outgoing = setup({ direction: 'outgoing', createdBy: ACTOR });
    const outSubject = await outgoing.adapter.subject({} as never, LETTER, actor);
    expect(outSubject.roles.has('author')).toBe(true);
    expect(outSubject.roles.has('registrar')).toBe(false);
  });

  it('роли резолюции: исполнитель письма, расписавший, наблюдатель, получатель', async () => {
    const { adapter } = setup({ executorId: ACTOR, resolverId: ACTOR }, [
      { userId: ACTOR, role: 'observer' },
      { userId: ACTOR, role: 'reader' },
      { userId: ACTOR, role: 'task' },
    ]);
    const subject = await adapter.subject({} as never, LETTER, actor);
    expect([...subject.roles].sort()).toEqual(['executor', 'observer', 'reader', 'resolver']);
  });

  it('факты нейтральные: гейтов у писем нет', async () => {
    const { adapter } = setup();
    const subject = await adapter.subject({} as never, LETTER, actor);
    expect(subject.facts).toMatchObject({
      openSubtasks: 0,
      checklistDone: 0,
      spentMinutes: 0,
      hasResult: false,
      resultFileCount: 0,
    });
  });

  it('факты резолюции: срок письма и заполненность полей категории (#463)', async () => {
    const deadline = new Date('2026-12-01T00:00:00.000Z');
    const { adapter } = setup(
      {
        resolution: 'Поручить',
        executorId: EXECUTOR,
        projectId: 'project',
        addresseeId: ADDRESSEE,
        responseDeadline: deadline,
      },
      [{ userId: EXECUTOR, role: 'reader' }],
    );
    const subject = await adapter.subject({} as never, LETTER, actor);
    expect(subject.facts.deadline).toEqual(deadline);
    expect(subject.facts.filledFields).toEqual({
      resolution: true,
      executor: true,
      project: true,
      readers: true,
      addressee: true,
    });
  });

  it('пустые поля категории — заполненность false', async () => {
    const { adapter } = setup();
    const subject = await adapter.subject({} as never, LETTER, actor);
    expect(subject.facts.filledFields).toEqual({
      resolution: false,
      executor: false,
      project: false,
      readers: false,
      addressee: false,
    });
  });

  it('чужие роли не появляются', async () => {
    const { adapter } = setup();
    const subject = await adapter.subject({} as never, LETTER, actor);
    expect(subject.roles.size).toBe(0);
  });

  it('счётчики стадий и пересчёт группы — через репозиторий', async () => {
    const { adapter, letters } = setup();
    expect(await adapter.countByStages(['stage-new'])).toEqual({ 'stage-new': 2 });
    expect(await adapter.restateStage('stage-new', 'active')).toBe(1);
    expect(letters.restateStage).toHaveBeenCalledWith('stage-new', 'active');
  });

  it('#1151: пропущенное письмо не считается перенесённым', async () => {
    const { adapter, letters, mover } = setup();
    letters.byStagePage.mockResolvedValueOnce([{ id: 'l1' }, { id: 'l2' }]);
    letters.findDetailById.mockImplementation(async (id: string) =>
      id === 'l1'
        ? row({ id: 'l1', stageId: 'stage-new' })
        : row({ id: 'l2', stageId: 'stage-elsewhere' }),
    );

    const moved = await adapter.migrateStage('stage-new', { id: 'stage-target' } as never);

    expect(moved).toBe(1);
    expect(mover.apply).toHaveBeenCalledTimes(1);
  });
});

describe('окно письма (#634, #463)', () => {
  it('поля задачи окно письма не принимает — 422 вместо тихого игнора', async () => {
    const { adapter } = setup();
    await expect(
      adapter.applyForm({} as never, LETTER, actor, {
        fields: { description: 'x' },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      details: { unexpected: ['fields.description'], missing: [] },
    });
    await expect(
      adapter.applyForm({} as never, LETTER, actor, {
        fields: { assigneeId: EXECUTOR, plannedMinutes: 60 },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      details: { unexpected: ['fields.assigneeId', 'fields.plannedMinutes'] },
    });
  });

  it('комментарий окна применяет движок — адаптер его не отвергает', async () => {
    const { adapter, resolution } = setup();
    await expect(
      adapter.applyForm({} as never, LETTER, actor, { comment: 'Причина' }),
    ).resolves.toEqual({ fields: {}, timeEntryId: null, result: null });
    expect(resolution.apply).not.toHaveBeenCalled();
  });

  it('поля письма окна пишет писатель реквизитов резолюции (#463)', async () => {
    const { adapter, resolution } = setup();
    const applied = await adapter.applyForm({} as never, LETTER, actor, {
      fields: {
        resolution: 'Поручить подготовку',
        executorId: EXECUTOR,
        addresseeId: ADDRESSEE,
        projectId: null,
        deadline: '2026-12-01T10:00:00.000Z',
        observerIds: [ACTOR],
        readerIds: [ADDRESSEE],
      },
    });
    expect(resolution.apply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ id: LETTER }),
      {
        resolution: 'Поручить подготовку',
        executorId: EXECUTOR,
        addresseeId: ADDRESSEE,
        projectId: null,
        deadline: '2026-12-01T10:00:00.000Z',
        observerIds: [ACTOR],
        readerIds: [ADDRESSEE],
      },
      ACTOR,
      actor,
      { skipPressAutoComplete: true },
    );
    // Дифф полей — в журнал перехода (#380): только реальные изменения.
    expect(applied.fields).toEqual({
      resolution: { from: null, to: 'Поручить подготовку' },
      executorId: { from: null, to: EXECUTOR },
      addresseeId: { from: null, to: ADDRESSEE },
      deadline: { from: null, to: '2026-12-01' },
      observerIds: { from: [], to: [ACTOR] },
      readerIds: { from: [], to: [ADDRESSEE] },
    });
  });

  it('атрибуты окна пишет штатный писатель значений письма с trusted: false и правами актёра', async () => {
    const { adapter, fields } = setup();
    fields.applyValues.mockResolvedValueOnce([{ fieldId: 'cf-1', from: null, to: 'значение' }]);
    const applied = await adapter.applyForm({} as never, LETTER, actor, {
      fields: { customFields: { 'cf-1': 'значение' } },
    });
    expect(fields.applyValues).toHaveBeenCalledWith(
      {},
      {
        letterId: LETTER,
        values: { 'cf-1': 'значение' },
        actor: { id: ACTOR, permissions: actor.permissions },
        trusted: false,
        formulaWrite: false,
      },
    );
    expect(applied.fields).toEqual({ 'cf.cf-1': { from: null, to: 'значение' } });
  });

  it('формульная ячейка в окне перехода — 422 FORMULA_CELL_LOCKED (#660)', async () => {
    const { adapter, fields } = setup({ customFields: { 'cf-1': 'старое' } });
    fields.lockedFieldIds.mockResolvedValueOnce(new Set(['cf-1']));
    await expect(
      adapter.applyForm({} as never, LETTER, actor, {
        fields: { customFields: { 'cf-1': 'новое' } },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.FORMULA_CELL_LOCKED,
      details: { fields: ['cf-1'] },
    });
    expect(fields.applyValues).not.toHaveBeenCalled();
  });

  it('повтор того же значения формулу не проверяет', async () => {
    const { adapter, fields } = setup({ customFields: { 'cf-1': 'значение' } });
    await adapter.applyForm({} as never, LETTER, actor, {
      fields: { customFields: { 'cf-1': 'значение' } },
    });
    expect(fields.lockedFieldIds).not.toHaveBeenCalled();
  });
});

describe('сбор отметок письма (#463)', () => {
  it('subject несёт коллективную кнопку актора и наличие открытого раунда', async () => {
    const { adapter, press } = setup();
    press.submittableTransitionIds.mockResolvedValueOnce(new Set(['tr-press']));
    press.hasOpenRound.mockResolvedValueOnce(true);
    const subject = await adapter.subject({} as never, LETTER, actor);
    expect(press.submittableTransitionIds).toHaveBeenCalledWith({}, 'letter', LETTER, ACTOR);
    expect(press.hasOpenRound).toHaveBeenCalledWith({}, 'letter', LETTER);
    expect(subject.pressTransitionIds).toEqual(new Set(['tr-press']));
    expect(subject.pressRoundExists).toBe(true);
  });

  it('кнопки актора нет — pressTransitionIds не заполняется (условия «кто» работают)', async () => {
    const { adapter } = setup();
    const subject = await adapter.subject({} as never, LETTER, actor);
    expect(subject.pressTransitionIds).toBeUndefined();
    expect(subject.pressRoundExists).toBe(false);
  });

  it('pressWaiting: ждущие отметки — держатели, сдавшие и снятые — нет', async () => {
    const { adapter, press } = setup();
    press.viewForRecord.mockResolvedValueOnce({
      order: 'parallel',
      completed: false,
      entries: [
        { userId: 'u1', order: 0, state: 'waiting' },
        { userId: 'u2', order: 1, state: 'pressed' },
        { userId: 'u3', order: 2, state: 'returned' },
        { userId: 'u4', order: 3, state: 'excluded' },
      ],
    } as never);
    await expect(adapter.pressWaiting({} as never, LETTER)).resolves.toEqual(['u1', 'u3']);
    expect(press.viewForRecord).toHaveBeenCalledWith(
      'letter',
      LETTER,
      'stage-new',
      'someone',
      false,
      {},
    );
  });

  it('pressWaiting: «по очереди» ждёт только первый в очереди', async () => {
    const { adapter, press } = setup();
    press.viewForRecord.mockResolvedValueOnce({
      order: 'sequential',
      completed: false,
      entries: [
        { userId: 'u2', order: 2, state: 'waiting' },
        { userId: 'u1', order: 1, state: 'returned' },
      ],
    } as never);
    await expect(adapter.pressWaiting({} as never, LETTER)).resolves.toEqual(['u1']);
  });

  it('pressWaiting: «по очереди» пропускает уволенного и отдаёт следующего активного (DATA-18)', async () => {
    const { adapter, press, profiles } = setup();
    press.viewForRecord.mockResolvedValueOnce({
      order: 'sequential',
      completed: false,
      entries: [
        { userId: 'u-fired', order: 1, state: 'waiting' },
        { userId: 'u-active', order: 2, state: 'waiting' },
      ],
    } as never);
    profiles.filterActiveUserIds.mockResolvedValueOnce(['u-active']);
    await expect(adapter.pressWaiting({} as never, LETTER)).resolves.toEqual(['u-active']);
  });

  it('pressWaiting: завершённый раунд и отсутствие письма — ждущих нет', async () => {
    const { adapter, press, letters } = setup();
    press.viewForRecord.mockResolvedValueOnce({ completed: true, entries: [] } as never);
    await expect(adapter.pressWaiting({} as never, LETTER)).resolves.toEqual([]);
    letters.findDetailById.mockResolvedValueOnce(null);
    await expect(adapter.pressWaiting({} as never, LETTER)).resolves.toEqual([]);
  });

  it('смена стадии стартует раунд коллективной кнопки в той же транзакции', async () => {
    const { adapter, press } = setup();
    await adapter.applyStage(
      {} as never,
      LETTER,
      { id: 'stage-acquaint', name: 'Ознакомление', systemState: 'active', outcome: null },
      ACTOR,
      {
        transitionId: 'tr1',
        cause: 'transition',
        transitionName: 'Для ознакомления',
        pressReturnUserIds: ['u1'],
      },
    );
    expect(press.ensureForStage).toHaveBeenCalledWith({}, 'letter', LETTER, {
      notify: true,
      actorId: ACTOR,
      returnUserIds: ['u1'],
    });
  });
});

it('numberTarget/applyNumbers: проект письма и запись номера', async () => {
  const { adapter, letters, events } = setup({ projectId: 'project', customFields: { f: 'Вх-1' } });
  const target = await adapter.numberTarget({} as never, LETTER);
  expect(target).toMatchObject({ host: 'letter', projectId: 'project', portfolioId: 'pf' });
  expect(target.sources.self).toMatchObject({ f: 'Вх-1' });
  expect(target.sources.project).toMatchObject({ f: 'П-1' });
  await adapter.applyNumbers({} as never, LETTER, ACTOR, { f: 'Вх-2' });
  expect(letters.update).toHaveBeenCalled();
  expect(events.emit).toHaveBeenCalled();
});
