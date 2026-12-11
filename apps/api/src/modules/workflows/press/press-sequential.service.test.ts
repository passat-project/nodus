import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { PressService } from './press.service.js';

const USER = { id: 'u1', permissions: [] } as unknown as AuthUser;

/**
 * Последовательный сбор (order: 'sequential', #1416):
 * при сдаче первого участника ход переходит к следующему ожидающему —
 * ему уходит адресное уведомление без лишнего спама остальным.
 */
describe('PressService sequential handoff (#1416)', () => {
  it('будит следующего ожидающего участника после сдачи предыдущего', async () => {
    const config = {
      order: 'sequential',
      quorum: { kind: 'all' },
      sources: [{ kind: 'coexecutors' }],
      excludeAuthor: true,
    };
    const round = {
      id: 'r1',
      stageId: 's1',
      transitionId: 'tr1',
      transitionName: 'Ознакомлен',
      config,
      form: { enabled: false, sections: [] },
      entries: [
        { id: 'e1', userId: 'u1', state: 'waiting', order: 0, input: null, result: null },
        { id: 'e2', userId: 'u2', state: 'waiting', order: 1, input: null, result: null },
        { id: 'e3', userId: 'u3', state: 'waiting', order: 2, input: null, result: null },
      ],
    };
    const repo = {
      findOpenRound: vi.fn(async () => round),
      updateEntry: vi.fn(async () => void 0),
      completeRound: vi.fn(async () => void 0),
    };
    const rounds = { viewForRecord: vi.fn(async () => ({ id: 'r1' })) };
    const host = {
      lockForPress: vi.fn(async () => ({
        id: 't1',
        stageId: 's1',
        workflowId: 'w1',
        title: 'Задача',
      })),
      canManage: vi.fn(async () => false),
      submitEffects: vi.fn(async () => ({ timeEntryId: null, fileCount: null })),
      withdrawEffects: vi.fn(async () => void 0),
      events: {
        started: vi.fn(async () => void 0),
        updated: vi.fn(async () => void 0),
        submitted: vi.fn(async () => void 0),
        completionBlocked: vi.fn(async () => void 0),
      },
      reasons: { gateLabels: {} },
    };
    const runTx = (fn: (tx: unknown) => unknown) => fn({});
    const service = new PressService(
      { run: vi.fn(runTx), runRetryable: vi.fn(runTx) } as never,
      repo as never,
      rounds as never,
      { get: vi.fn(() => host), has: vi.fn(() => true) } as never,
      { write: vi.fn(async () => void 0) } as never,
      { checkPressInput: vi.fn(() => ({ missing: [], unexpected: [] })) } as never,
      { get: vi.fn(() => ({ execute: vi.fn() })) } as never,
    );

    await service.submit(USER, 'task', 't1', {});

    expect(host.events.started).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        transitionName: 'Ознакомлен',
        participantIds: ['u2'],
        broadcast: false,
        actorId: 'u1',
      }),
    );
  });
});
