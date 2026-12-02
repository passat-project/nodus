import { describe, expect, it, vi } from 'vitest';

import { PressRosterService } from './press-roster.service.js';

/** Живой состав раунда (#965, обобщено по категориям #463): снятие из кворума и результат карточки. */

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
    updateEntry: vi.fn(async () => void 0),
    cancelOpenRound: vi.fn(async () => void 0),
    completeRound: vi.fn(async () => void 0),
  };
  const sources = { resolve: vi.fn(async () => [{ userId: 'u1', order: 0 }]) };
  const pressEvents = {
    updated: vi.fn(async () => void 0),
    completionBlocked: vi.fn(async () => void 0),
  };
  const host = {
    record: vi.fn(async () => RECORD),
    events: pressEvents,
  };
  const hosts = { get: vi.fn(() => host), has: vi.fn(() => true) };
  const records = { write: vi.fn(async () => void 0) };
  const engine = { execute: vi.fn(async () => ({ stage: {}, recordId: 'rec' })) };
  const service = new PressRosterService(
    repo as never,
    sources as never,
    hosts as never,
    records as never,
    { get: vi.fn(() => engine) } as never,
  );
  return { service, repo, sources, records, engine, pressEvents, round: ROUND };
}

describe('PressRosterService (#965)', () => {
  it('результат из карточки обновляет отметку автора', async () => {
    const { service, repo } = setup();
    await service.syncResult({} as never, 'task', 't1', 'u1', {
      text: 'Итог из карточки',
      messageIds: [],
      attachmentIds: [],
      fileCount: 0,
      minutes: null,
      date: null,
    });
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({
        result: expect.objectContaining({ text: 'Итог из карточки' }),
      }),
    );
  });

  it('снятый участник уходит из раунда и не блокирует кворум', async () => {
    const { service, repo, engine } = setup();
    const waiting = {
      ...ROUND.entries[0]!,
      id: 'e2',
      userId: 'u2',
      order: 1,
      state: 'waiting',
      pressedAt: null,
      input: null,
      result: null,
    };
    repo.findOpenRound.mockResolvedValueOnce({
      ...ROUND,
      entries: [...ROUND.entries, waiting as never],
    });
    const tx = { $executeRawUnsafe: vi.fn() };
    await service.syncRemoved(tx as never, 'task', 't1', ['u2'], {
      id: 'manager',
      permissions: [],
    });
    expect(repo.updateEntry).toHaveBeenCalledWith(
      tx,
      'e2',
      expect.objectContaining({ state: 'excluded' }),
    );
    expect(repo.completeRound).toHaveBeenCalled();
    expect(engine.execute).toHaveBeenCalledWith(
      tx,
      't1',
      'task',
      expect.objectContaining({ id: 'manager' }),
      { transitionId: 'tr1' },
      expect.objectContaining({ pressCompletion: true }),
    );
  });

  it('добавленный участник возвращается из excluded в waiting без старого результата', async () => {
    const { service, repo } = setup();
    const excluded = {
      ...ROUND.entries[0]!,
      state: 'excluded',
      pressedAt: new Date(),
      input: { result: { text: 'Старое', messageIds: [] } },
      result: { text: 'Старое', messageIds: [], fileCount: 1, minutes: 10, date: null },
    };
    repo.findOpenRound.mockResolvedValueOnce({ ...ROUND, entries: [excluded as never] });
    await service.syncAdded({} as never, 'task', 't1', 'u1');
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({
        state: 'waiting',
        returnReason: null,
        result: null,
        input: null,
        pressedAt: null,
      }),
    );
  });

  it('смена роли на наблюдателя не возвращает снятого в кворум', async () => {
    const { service, repo, sources } = setup();
    sources.resolve.mockResolvedValueOnce([]);
    const excluded = { ...ROUND.entries[0]!, state: 'excluded' };
    repo.findOpenRound.mockResolvedValueOnce({ ...ROUND, entries: [excluded as never] });
    await service.syncAdded({} as never, 'task', 't1', 'u1');
    expect(repo.updateEntry).not.toHaveBeenCalled();
  });
});
