import { describe, expect, it, vi } from 'vitest';

import { UserDeactivatedPressHandler } from './user-deactivated-press.handler.js';

const RECORD = {
  id: 't1',
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: 'creator',
  systemState: 'active',
};

const entry = (userId: string, state: string, order: number) => ({
  id: `e-${userId}`,
  roundId: 'r1',
  userId,
  state,
  order,
});

function setup(entries: ReturnType<typeof entry>[], entityKind = 'task') {
  const round = {
    id: 'r1',
    entityKind,
    entityId: 't1',
    stageId: 's1',
    transitionId: 'tr1',
    transitionName: 'Завершить',
    config: { sources: [{ kind: 'coexecutors' }], quorum: { kind: 'all' } },
    completedAt: null,
    cancelledAt: null,
    entries,
  };
  const repo = {
    findOpenRoundsForUser: vi.fn(async () => [round]),
    findRoundById: vi.fn(async () => round),
    updateEntry: vi.fn(async () => undefined),
    completeRound: vi.fn(async () => undefined),
  };
  const host = {
    lockForPress: vi.fn(async () => RECORD),
    reasons: {
      deactivated: 'Сотрудник деактивирован',
      quorumAfterRemoval: 'Кворум собран после снятия участника — нажмите кнопку',
    },
    events: {
      updated: vi.fn(async () => undefined),
      completionBlocked: vi.fn(async () => undefined),
    },
  };
  const hosts = { get: vi.fn(() => host), has: vi.fn(() => true) };
  const records = { write: vi.fn(async () => undefined) };
  const handler = new UserDeactivatedPressHandler(
    {
      run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({ $executeRawUnsafe: vi.fn() })),
    } as never,
    repo as never,
    hosts as never,
    records as never,
  );
  return { handler, repo, hosts, host, records };
}

describe('UserDeactivatedPressHandler (#434, В3; #463)', () => {
  it('снимает деактивированного с причиной категории; кворум не собран — перехода нет', async () => {
    const { handler, repo, records, hosts } = setup([
      entry('u1', 'waiting', 0),
      entry('u2', 'waiting', 1),
    ]);
    await handler.handle({ payload: { userId: 'u1' } } as never);
    expect(hosts.get).toHaveBeenCalledWith('task');
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e-u1',
      expect.objectContaining({ state: 'excluded', returnReason: 'Сотрудник деактивирован' }),
    );
    expect(records.write).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recordKind: 'exclude', participantId: 'u1' }),
    );
    expect(repo.completeRound).not.toHaveBeenCalled();
  });

  it('после снятия кворум собран — раунд закрыт, ответственный уведомлён', async () => {
    const { handler, repo, host } = setup([entry('u1', 'waiting', 0), entry('u2', 'pressed', 1)]);
    await handler.handle({ payload: { userId: 'u1' } } as never);
    expect(repo.completeRound).toHaveBeenCalledTimes(1);
    expect(host.events.completionBlocked).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      null,
      expect.anything(),
      [expect.stringContaining('Кворум собран')],
    );
  });
});
