import { describe, expect, it, vi } from 'vitest';

import { PressRoundsService } from './press-rounds.service.js';

/** Жизненный цикл раунда (#434, решения владельца 11.11.2026; #463): пауза
 *  сохраняет прогресс, завершённый раунд читается, пустые источники дают
 *  статус для блокировки закрывающего перехода. Категория записи — через
 *  хост: его блокировка, причины и события. */

const RECORD = {
  id: 't1',
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: 'creator',
  systemState: 'active',
};

const ROUND = {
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
  form: { enabled: false, sections: [] },
  startedAt: new Date(),
  completedAt: null,
  cancelledAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  entries: [
    {
      id: 'e1',
      roundId: 'r1',
      userId: 'u1',
      order: 0,
      state: 'pressed',
      pressedAt: new Date(),
      input: { result: { text: 'Готово', messageIds: [] } },
      result: { text: 'Готово', messageIds: [], fileCount: 0, minutes: null, date: null },
      timeEntryId: null,
      returnReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ],
};

function setup() {
  const repo = {
    findOpenRound: vi.fn(async () => ROUND),
    findLatestCompletedRound: vi.fn(async () => ({ ...ROUND, completedAt: new Date() })),
    findLatestRoundForUser: vi.fn(async () => ({ ...ROUND, completedAt: new Date() })),
    cancelOpenRound: vi.fn(async () => void 0),
    createRound: vi.fn(async () => ROUND),
    nextCycle: vi.fn(async () => 1),
    updateEntry: vi.fn(async () => void 0),
    completeRound: vi.fn(async () => void 0),
  };
  const sources = { resolve: vi.fn(async () => [{ userId: 'u1', order: 0 }]) };
  const host = {
    record: vi.fn(async () => RECORD),
    lockForPress: vi.fn(async () => RECORD),
    visibleOnly: vi.fn(async (_tx: unknown, _rec: unknown, ids: readonly string[]) => [...ids]),
    reasons: { excluded: 'Снят', returned: 'Возврат' },
    events: { started: vi.fn(async () => void 0) },
  };
  const hosts = { get: vi.fn(() => host), has: vi.fn(() => true) };
  const pressReader = {
    pressTransitionsForStage: vi.fn(async () => [
      { id: 'tr1', name: 'Завершить', sortOrder: 0, press: ROUND.config, form: ROUND.form },
    ]),
  };
  const users = {
    findRefs: vi.fn(async () => [{ id: 'u1', displayName: 'Иван' }]),
    filterActiveUserIds: vi.fn(async (ids: readonly string[]) => [...ids]),
  };
  const service = new PressRoundsService(
    repo as never,
    sources as never,
    hosts as never,
    pressReader as never,
    users as never,
  );
  return { service, repo, sources, host, pressReader };
}

describe('PressRoundsService (#434)', () => {
  it('пауза сохраняет открытый раунд: не отменяет и не создаёт новый', async () => {
    const { service, repo, host } = setup();
    host.lockForPress.mockResolvedValueOnce({ ...RECORD, systemState: 'paused' });

    const state = await service.ensureForStage({} as never, 'task', 't1');

    expect(state).toEqual({ transitionId: null, roundStarted: true, emptySources: false });
    expect(repo.cancelOpenRound).not.toHaveBeenCalled();
    expect(repo.createRound).not.toHaveBeenCalled();
  });

  it('возврат в статус: выбранные — returned, остальные сохраняют отметки (В2)', async () => {
    const { service, repo, host } = setup();
    repo.findOpenRound.mockResolvedValueOnce(null as never);
    repo.findLatestCompletedRound.mockResolvedValueOnce({
      ...ROUND,
      completedAt: new Date(),
      entries: [
        { ...ROUND.entries[0]! },
        { ...ROUND.entries[0]!, id: 'e2', userId: 'u2', order: 1 },
        {
          ...ROUND.entries[0]!,
          id: 'e3',
          userId: 'u3',
          order: 2,
          state: 'excluded',
          pressedAt: null,
          input: null,
          result: null,
        },
        {
          ...ROUND.entries[0]!,
          id: 'e4',
          userId: 'u4',
          order: 3,
          state: 'waiting',
          pressedAt: null,
          input: null,
          result: null,
        },
      ],
    } as never);

    const state = await service.ensureForStage({} as never, 'task', 't1', {
      notify: true,
      returnUserIds: ['u1'],
    });

    expect(state.roundStarted).toBe(true);
    const calls = repo.createRound.mock.calls as unknown as [
      unknown,
      { entityKind: string; entries: { userId: string; state: string }[] },
    ][];
    const created = calls[0]?.[1];
    expect(created?.entityKind).toBe('task');
    expect(created?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: 'u1', state: 'returned' }),
        expect.objectContaining({ userId: 'u2', state: 'pressed' }),
        expect.objectContaining({ userId: 'u3', state: 'excluded' }),
        expect.objectContaining({ userId: 'u4', state: 'excluded' }),
      ]),
    );
    expect(host.events.started).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ participantIds: ['u1'] }),
    );
  });

  it('активная стадия: существующий раунд той же кнопки продолжается', async () => {
    const { service, repo } = setup();
    const state = await service.ensureForStage({} as never, 'task', 't1');
    expect(state).toEqual({ transitionId: 'tr1', roundStarted: true, emptySources: false });
    expect(repo.createRound).not.toHaveBeenCalled();
  });

  it('пустые источники: кнопка настроена, раунда нет — статус для 409', async () => {
    const { service, repo, sources } = setup();
    repo.findOpenRound.mockResolvedValueOnce(null as never);
    sources.resolve.mockResolvedValueOnce([]);

    const state = await service.ensureForStage({} as never, 'task', 't1');

    expect(state).toEqual({ transitionId: 'tr1', roundStarted: false, emptySources: true });
    expect(repo.createRound).not.toHaveBeenCalled();
  });

  it('после кворума карточка читает последний завершённый раунд (read-only)', async () => {
    const { service, repo } = setup();
    repo.findOpenRound.mockResolvedValueOnce(null as never);

    const view = await service.viewForRecord('task', 't1', 'closed-stage', 'viewer');

    expect(view?.completed).toBe(true);
    expect(view?.canSubmit).toBe(false);
    expect(view?.canReturn).toBe(false);
    expect(view?.entries[0]?.result?.text).toBe('Готово');
  });

  it('ответ внешнему нажавшему: последний раунд его собственной отметки', async () => {
    const { service, repo } = setup();
    const view = await service.viewLatestForRecord('task', 't1', 'external');
    expect(view?.id).toBe('r1');
    expect(repo.findLatestRoundForUser).toHaveBeenCalledWith(undefined, 'task', 't1', 'external');
  });

  it('чужой открытый раунд следующей стадии не отдаётся (#434, security)', async () => {
    const { service, repo } = setup();
    const foreign = {
      ...ROUND,
      id: 'r2',
      entries: [{ ...ROUND.entries[0], userId: 'other' }],
    };
    repo.findOpenRound.mockResolvedValueOnce(foreign as never);
    repo.findLatestRoundForUser.mockResolvedValueOnce({ ...ROUND, completedAt: new Date() });

    const view = await service.viewLatestForRecord('task', 't1', 'u1');

    expect(view?.id).toBe('r1');
    expect(view?.entries.map((entry) => entry.userId)).toEqual(['u1']);
  });
});
