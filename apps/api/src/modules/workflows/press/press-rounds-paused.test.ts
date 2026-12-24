import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { PressRoundsService } from './press-rounds.service.js';

const TX = { tx: true } as unknown as TransactionClient;

describe('PressRoundsService: раунд на паузе при чужой стадии (W3-17)', () => {
  it('hasOpenRound, submittableTransitionIds и isParticipantInOpenRound игнорируют раунд чужой стадии', async () => {
    const repo = {
      findOpenRoundId: vi.fn(async () => ({ id: 'r1', stageId: 's-work' })),
      findOpenRound: vi.fn(async () => ({
        id: 'r1',
        stageId: 's-work',
        transitionId: 'tr1',
        config: { order: 'parallel', quorum: { kind: 'all' }, sources: [] },
        entries: [{ userId: 'u1', state: 'waiting', order: 0 }],
      })),
      findLatestCompletedRound: vi.fn(async () => null),
    };
    const rounds = new PressRoundsService(
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(rounds.hasOpenRound(TX, 'task', 't1', 's-paused')).resolves.toBe(false);
    await expect(rounds.hasOpenRound(TX, 'task', 't1', 's-work')).resolves.toBe(true);
    await expect(
      rounds.submittableTransitionIds(TX, 'task', 't1', 'u1', 's-paused'),
    ).resolves.toEqual(new Set());
    await expect(rounds.isParticipantInOpenRound(TX, 'task', 't1', 'u1', 's-paused')).resolves.toBe(
      false,
    );
  });
});
