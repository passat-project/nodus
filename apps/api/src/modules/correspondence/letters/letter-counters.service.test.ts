import { describe, expect, it, vi } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, Permission, type AuthUser } from '@nodus/contracts';

import { LetterCountersRepository } from './letter-counters.repository.js';
import { LetterCountersService } from './letter-counters.service.js';
import { LettersExtRepository } from './letters-ext.repository.js';

const U_REG = '00000000-0000-4000-8000-000000000001';
const U_EMP = '00000000-0000-4000-8000-000000000002';

describe('LetterCountersService и LetterCountersRepository (#465, #1416)', () => {
  it('возвращает 4-уровневые бакеты и суммы по вкладкам для канцелярии', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        new_incoming: 2,
        new_important: 1,
        new_normal: 1,
        incoming_action: 3,
        incoming_important: 1,
        incoming_normal: 2,
        incoming_quiet: 1,
        incoming_overdue: 1,
        outgoing_action: 1,
        outgoing_important: 0,
        outgoing_normal: 1,
        outgoing_quiet: 0,
      },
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
        {
          id: '10000000-0000-4000-8000-000000000002',
          workflowId: 'w1',
          code: 'ready_to_send',
          sortOrder: 2,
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
      overdue: 1,
      buckets: { urgent: 0, important: 2, normal: 4, quiet: 1 },
      newBuckets: { urgent: 0, important: 1, normal: 1, quiet: 0 },
      incomingBuckets: { urgent: 0, important: 1, normal: 2, quiet: 1 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 1, quiet: 0 },
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('для обычного сотрудника передаёт FALSE в ветку newIncoming и не включает очередь канцелярии', async () => {
    const countSummary = vi.fn().mockResolvedValue({
      newIncoming: 0,
      incomingActionRequired: 1,
      outgoingActionRequired: 2,
      overdue: 0,
      newBuckets: { ...EMPTY_UNREAD_BUCKETS },
      incomingBuckets: { urgent: 0, important: 0, normal: 1, quiet: 0 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 2, quiet: 0 },
    });
    const ext = new LettersExtRepository({} as never);
    const catalog = { liveStageFlags: vi.fn().mockResolvedValue([]) };
    const service = new LetterCountersService({ countSummary } as never, ext, catalog as never);
    const employee = { id: U_EMP, permissions: [] } as unknown as AuthUser;

    const result = await service.counters(employee);
    expect(result).toEqual({
      actionRequired: 3,
      newIncoming: 0,
      incomingActionRequired: 1,
      outgoingActionRequired: 2,
      overdue: 0,
      buckets: { urgent: 0, important: 0, normal: 3, quiet: 0 },
      newBuckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      incomingBuckets: { urgent: 0, important: 0, normal: 1, quiet: 0 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 2, quiet: 0 },
    });
    const [predicates] = countSummary.mock.calls[0]!;
    expect(predicates.newCond.sql).toBe('FALSE');
  });
});
