import { describe, expect, it, vi } from 'vitest';

import { PressAdminService } from './press-admin.service.js';

const RECORD = {
  id: 't1',
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: 'creator',
  systemState: 'active',
};

const entry = (state: string, id = 'e1', userId = 'u1', order = 0) => ({
  id,
  roundId: 'r1',
  userId,
  order,
  state,
  pressedAt: null,
  input: null,
  result: null,
  timeEntryId: null,
  returnReason: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

function setup(state = 'pressed') {
  const round = {
    id: 'r1',
    entityKind: 'task',
    entityId: 't1',
    stageId: 's1',
    transitionId: 'tr1',
    transitionName: 'Завершить',
    cycle: 1,
    config: {
      sources: [{ kind: 'coexecutors' }],
      quorum: { kind: 'all' },
      order: 'parallel',
      excludeAuthor: true,
    },
    form: { enabled: true, sections: [{ kind: 'result' }] },
    startedAt: new Date(),
    completedAt: null,
    cancelledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    entries: [entry(state)],
  };
  const repo = {
    findOpenRound: vi.fn(async () => round),
    updateEntry: vi.fn(async (_tx, id, data) => ({ id, ...data })),
    completeRound: vi.fn(async () => ({ ...round, completedAt: new Date() })),
  };
  const view = { id: 'r1', pressed: 1, total: 1 } as never;
  const rounds = { viewForRecord: vi.fn(async () => view) };
  const host = {
    lockForPress: vi.fn(async () => RECORD),
    canManage: vi.fn(async (_tx, _record, user: { id: string }) => user.id === 'assignee'),
    events: {
      updated: vi.fn(async () => void 0),
      returned: vi.fn(async () => void 0),
    },
  };
  const hosts = { get: vi.fn(() => host), has: vi.fn(() => true) };
  const records = { write: vi.fn(async () => void 0) };
  const engine = { execute: vi.fn(async () => ({ stage: {}, recordId: 'rec' })) };
  const run = vi.fn(async (fn: (tx: unknown) => unknown) => fn({}));
  const runRetryable = vi.fn(async (fn: (tx: unknown) => unknown) => fn({}));
  const service = new PressAdminService(
    { run, runRetryable } as never,
    repo as never,
    rounds as never,
    hosts as never,
    records as never,
    { get: vi.fn(() => engine) } as never,
  );
  return { service, repo, rounds, host, records, engine, round, run, runRetryable };
}

describe('PressAdminService (#434)', () => {
  it('возврат: нажатая отметка → returned, причина и журнал', async () => {
    const { service, repo, records, host, round } = setup('pressed');
    repo.findOpenRound.mockResolvedValue({
      ...round,
      entries: [entry('pressed', 'e1', 'assignee')],
    });
    await service.returnEntries({ id: 'assignee', permissions: [] } as never, 'task', 't1', {
      userIds: ['assignee'],
      reason: 'Доработать раздел',
    });
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({ state: 'returned', returnReason: 'Доработать раздел' }),
    );
    expect(records.write).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recordKind: 'return', participantId: 'assignee' }),
    );
    expect(host.events.returned).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'assignee',
      expect.anything(),
      ['assignee'],
      'Доработать раздел',
      false,
    );
  });

  it('возврат чужих отметок — только ответственный/право правки', async () => {
    const { service } = setup('pressed');
    await expect(
      service.returnEntries({ id: 'u1', permissions: [] } as never, 'task', 't1', {
        userIds: ['assignee'],
        reason: 'Причина',
      }),
    ).rejects.toThrow();
  });

  it('возврат без нажатых отметок — ошибка валидации', async () => {
    const { service, round } = setup('waiting');
    await expect(
      service.returnEntries({ id: 'assignee', permissions: [] } as never, 'task', 't1', {
        userIds: ['assignee'],
        reason: 'Причина',
      }),
    ).rejects.toThrow();
    expect(round.entries[0]?.state).toBe('waiting');
  });

  it('снятие: excluded + причина + журнал', async () => {
    const { service, repo, records, round } = setup('waiting');
    repo.findOpenRound.mockResolvedValue({
      ...round,
      entries: [entry('waiting', 'e1', 'u1', 0), entry('waiting', 'e2', 'u2', 1)],
    });
    const view = await service.excludeEntries(
      { id: 'assignee', permissions: [] } as never,
      'task',
      't1',
      { userIds: ['u2'], reason: 'Уволен' },
    );
    expect(view).not.toBeNull();
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e2',
      expect.objectContaining({ state: 'excluded', returnReason: 'Уволен' }),
    );
    expect(records.write).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recordKind: 'exclude', participantId: 'u2' }),
    );
  });

  it('снятие последнего активного участника запрещено', async () => {
    const { service, round } = setup('waiting');
    await expect(
      service.excludeEntries({ id: 'assignee', permissions: [] } as never, 'task', 't1', {
        userIds: ['u1'],
        reason: 'Причина',
      }),
    ).rejects.toThrow();
    expect(round.entries[0]?.state).toBe('waiting');
  });

  it('снятие ждущего при собранном кворуме выполняет переход', async () => {
    const { service, repo, engine, round, runRetryable } = setup('waiting');
    repo.findOpenRound.mockResolvedValue({
      ...round,
      entries: [entry('pressed', 'e1', 'assignee', 0), entry('waiting', 'e2', 'u1', 1)],
    });
    const view = await service.excludeEntries(
      { id: 'assignee', permissions: [] } as never,
      'task',
      't1',
      { userIds: ['u1'], reason: 'Уволен' },
    );
    expect(runRetryable).toHaveBeenCalledTimes(1);
    expect(view).toBeNull();
    expect(repo.completeRound).toHaveBeenCalled();
    expect(engine.execute).toHaveBeenCalledWith(
      expect.anything(),
      't1',
      'task',
      expect.objectContaining({ id: 'assignee' }),
      { transitionId: 'tr1' },
      { pressCompletion: true, lastPressedUserId: 'assignee' },
    );
  });

  it('кворум снятием: итогом становится последняя сданная отметка (решение 3A)', async () => {
    const { service, repo, engine, round } = setup('waiting');
    const pressed = (id: string, userId: string, order: number, text: string, day: number) => ({
      ...entry('pressed', id, userId, order),
      pressedAt: new Date(`2026-01-0${day}T10:00:00.000Z`),
      result: { text, messageIds: [], fileCount: 0, minutes: null, date: null },
      input: { result: { text, messageIds: [] }, comment: `Комментарий ${text}` },
    });
    repo.findOpenRound.mockResolvedValue({
      ...round,
      form: {
        enabled: true,
        sections: [{ kind: 'result' }, { kind: 'comment', required: false }],
      },
      entries: [
        pressed('e1', 'assignee', 0, 'Первый', 1),
        pressed('e2', 'u2', 1, 'Второй', 2),
        entry('waiting', 'e3', 'u3', 2),
      ],
    } as never);

    await service.excludeEntries({ id: 'assignee', permissions: [] } as never, 'task', 't1', {
      userIds: ['u3'],
      reason: 'Выбыл',
    });

    expect(engine.execute).toHaveBeenLastCalledWith(
      expect.anything(),
      't1',
      'task',
      expect.anything(),
      { transitionId: 'tr1' },
      {
        pressCompletion: true,
        lastPressedUserId: 'u2',
        form: {
          result: { text: 'Второй', messageIds: [], attachmentIds: [] },
          comment: 'Комментарий Второй',
        },
      },
    );
  });
});
