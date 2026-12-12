import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { PressAdminService } from './press-admin.service.js';
import { PressRepository } from './press.repository.js';
import type { PressRosterService } from './press-roster.service.js';
import type { PressRoundsService } from './press-rounds.service.js';
import type { PressService } from './press.service.js';
import { WorkflowPressProvider } from './workflow-press.provider.js';

describe('PressRepository.findLatestCompletedStagesBatch и WorkflowPressProvider.openRoundStatesBatch (#1441, #1440)', () => {
  it('возвращает последний завершённый этап и флаг участия актора для каждой записи', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { entityId: 'task-1', stageId: 'st-latest', entries: [{ id: 'e-1' }] },
      { entityId: 'task-1', stageId: 'st-older', entries: [] },
      { entityId: 'task-2', stageId: 'st-2', entries: [] },
    ]);
    const prisma = { pressRound: { findMany } } as unknown as PrismaService;
    const repo = new PressRepository(prisma);

    expect(await repo.findLatestCompletedStagesBatch(undefined, 'task', [], 'u-1')).toEqual(
      new Map(),
    );
    expect(findMany).not.toHaveBeenCalled();

    const map = await repo.findLatestCompletedStagesBatch(
      undefined,
      'task',
      ['task-1', 'task-2'],
      'u-1',
    );
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(map.get('task-1')).toEqual({ stageId: 'st-latest', actorParticipant: true });
    expect(map.get('task-2')).toEqual({ stageId: 'st-2', actorParticipant: false });
    expect(map.size).toBe(2);
  });

  it('включает completedStageId и inOpenPress для открытых и завершённых раундов', async () => {
    const openRound = {
      id: 'round-1',
      entityKind: 'task',
      entityId: 'task-open',
      stageId: 'st-open',
      transitionId: 'tr-press',
      config: {
        sources: [{ kind: 'coexecutors' }],
        quorum: { kind: 'all' },
        order: 'parallel',
        excludeAuthor: false,
      },
      completedAt: null,
      cancelledAt: null,
      entries: [
        {
          id: 'e-1',
          userId: 'u-1',
          state: 'waiting',
          order: 0,
        },
      ],
    };
    const repo = {
      findOpenRoundsBatch: vi.fn().mockResolvedValue([openRound]),
      findLatestCompletedStagesBatch: vi.fn().mockResolvedValue(
        new Map([
          ['task-open', { stageId: 'st-prev', actorParticipant: false }],
          ['task-completed-only', { stageId: 'st-review', actorParticipant: true }],
        ]),
      ),
    } as unknown as PressRepository;

    const provider = new WorkflowPressProvider(
      {} as PressRoundsService,
      {} as PressRosterService,
      {} as PressService,
      {} as PressAdminService,
      repo,
    );

    const tx = {} as TransactionClient;
    const states = await provider.openRoundStatesBatch(
      tx,
      'task',
      ['task-open', 'task-completed-only'],
      'u-1',
    );

    expect(states.get('task-open')?.hasOpenRound).toBe(true);
    expect(states.get('task-open')?.inOpenPress).toBe(true);
    expect(states.get('task-open')?.completedStageId).toBe('st-prev');
    expect(states.get('task-open')?.submittableTransitionIds.has('tr-press')).toBe(true);

    const completedOnly = states.get('task-completed-only');
    expect(completedOnly?.hasOpenRound).toBe(false);
    expect(completedOnly?.openRound).toBeNull();
    expect(completedOnly?.inOpenPress).toBe(false);
    expect(completedOnly?.completedStageId).toBe('st-review');
    expect(completedOnly?.completedStageActorParticipant).toBe(true);
  });
});
