import { describe, expect, it, vi } from 'vitest';

import { WorkflowPressProvider } from './workflow-press.provider.js';

/** Проверяет батчевое чтение открытых раундов для сводки ожидающих `TaskAwaitingSummary` (#2018). */
describe('WorkflowPressProvider.openRoundsAwaitingBatch', () => {
  function makeProvider(rounds: unknown[]) {
    const repo = {
      findOpenRoundsBatch: vi.fn(async () => rounds),
    };
    const provider = new WorkflowPressProvider(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      repo as never,
    );
    return { provider, repo };
  }

  it('возвращает пустую карту без обращения к БД при пустом списке recordIds', async () => {
    const { provider, repo } = makeProvider([]);
    const res = await provider.openRoundsAwaitingBatch(undefined, 'task', []);
    expect(res.size).toBe(0);
    expect(repo.findOpenRoundsBatch).not.toHaveBeenCalled();
  });

  it('преобразует валидные раунды и пропускает раунды с невалидным pressConfig', async () => {
    const { provider } = makeProvider([
      {
        entityId: 'task-1',
        stageId: 'stage-1',
        transitionName: 'Утвердить',
        config: {
          order: 'parallel',
          quorum: { kind: 'all' },
          sources: [{ kind: 'coexecutors' }],
        },
        entries: [
          { userId: 'u-1', order: 1, state: 'waiting' },
          { userId: 'u-2', order: 2, state: 'pressed' },
        ],
      },
      {
        entityId: 'task-broken',
        stageId: 'stage-2',
        transitionName: 'Битый',
        config: { order: 'invalid-order' },
        entries: [],
      },
    ]);

    const res = await provider.openRoundsAwaitingBatch(undefined, 'task', [
      'task-1',
      'task-broken',
    ]);
    expect(res.size).toBe(1);
    expect(res.get('task-1')).toEqual({
      stageId: 'stage-1',
      transitionName: 'Утвердить',
      order: 'parallel',
      quorum: { kind: 'all' },
      entries: [
        { userId: 'u-1', order: 1, state: 'waiting' },
        { userId: 'u-2', order: 2, state: 'pressed' },
      ],
    });
    expect(res.has('task-broken')).toBe(false);
  });
});
