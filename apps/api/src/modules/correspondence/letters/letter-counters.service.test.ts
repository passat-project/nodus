import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { LetterCountersRepository } from './letter-counters.repository.js';
import { LetterCountersService } from './letter-counters.service.js';
import { LettersExtRepository } from './letters-ext.repository.js';

const U_REG = '00000000-0000-4000-8000-000000000001';
const U_EMP = '00000000-0000-4000-8000-000000000002';

describe('LetterCountersService и LetterCountersRepository (#465)', () => {
  it('возвращает сумму newIncoming + incomingActionRequired + outgoingActionRequired для канцелярии', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([
        { new_incoming: 2, incoming_action_required: 3, outgoing_action_required: 1 },
      ]);
    const repo = new LetterCountersRepository({ $queryRaw: queryRaw } as never);
    const ext = new LettersExtRepository({} as never);
    const catalog = {
      liveStageFlags: vi.fn().mockResolvedValue([
        {
          id: '10000000-0000-4000-8000-000000000001',
          workflowId: 'w1',
          code: 'on_registration',
          sortOrder: 1,
          systemState: 'active',
          outcome: null,
          resultIssued: false,
        },
      ]),
    };
    const service = new LetterCountersService(repo, ext, catalog as never);
    const registrar = {
      id: U_REG,
      permissions: [Permission.CORRESPONDENCE_REGISTER],
    } as AuthUser;

    const result = await service.counters(registrar);
    expect(result).toEqual({
      actionRequired: 6,
      newIncoming: 2,
      incomingActionRequired: 3,
      outgoingActionRequired: 1,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('для обычного сотрудника передаёт FALSE в ветку newIncoming и не включает очередь канцелярии', async () => {
    const countBuckets = vi.fn().mockResolvedValue({
      newIncoming: 0,
      incomingActionRequired: 1,
      outgoingActionRequired: 2,
    });
    const ext = new LettersExtRepository({} as never);
    const catalog = { liveStageFlags: vi.fn().mockResolvedValue([]) };
    const service = new LetterCountersService({ countBuckets } as never, ext, catalog as never);
    const employee = { id: U_EMP, permissions: [] } as unknown as AuthUser;

    const result = await service.counters(employee);
    expect(result).toEqual({
      actionRequired: 3,
      newIncoming: 0,
      incomingActionRequired: 1,
      outgoingActionRequired: 2,
    });
    const [newCond] = countBuckets.mock.calls[0]!;
    expect(newCond.sql).toBe('FALSE');
  });
});
