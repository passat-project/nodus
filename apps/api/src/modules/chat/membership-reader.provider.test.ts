import { describe, expect, it, vi } from 'vitest';

import { MembershipReaderProvider } from './membership-reader.provider.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const L1 = '10000000-0000-4000-8000-000000000001';
const L2 = '10000000-0000-4000-8000-000000000002';
const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER = '00000000-0000-4000-8000-0000000000a1';

describe('MembershipReaderProvider (#465): unreadLetterIds', () => {
  it('возвращает пустое множество на пустой список и id писем с непрочитанными сообщениями', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ letter_id: L1 }]);
    const reader = new MembershipReaderProvider({ $queryRaw: queryRaw } as never, {} as never);

    expect([...(await reader.unreadLetterIds(U1, []))]).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();

    expect([...(await reader.unreadLetterIds(U1, [L1, L2]))]).toEqual([L1]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});

/** Порт членства (#771): уведомлениям нужен read-курсор беседы, чтобы не
 *  создавать строки по уже прочитанному на любом устройстве. */
describe('MembershipReaderProvider.conversationState: read-курсор (#771)', () => {
  function setup(rows: unknown[]): MembershipReaderProvider {
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ type: 'group', title: 'Проект' }])
        .mockResolvedValueOnce(rows),
    };
    return new MembershipReaderProvider(prisma as never, {} as never);
  }

  it('отдаёт lastReadSeq и lastReadAt участника', async () => {
    const provider = setup([
      {
        user_id: USER,
        muted: false,
        last_read_seq: 7n,
        last_read_at: new Date('2026-12-01T10:05:00.000Z'),
      },
    ]);
    const state = await provider.conversationState(CONV);
    expect(state?.members).toEqual([
      {
        userId: USER,
        muted: false,
        lastReadSeq: 7,
        lastReadAt: '2026-12-01T10:05:00.000Z',
      },
    ]);
  });

  it('курсор не двигался — нулевой seq и null-метка', async () => {
    const provider = setup([{ user_id: USER, muted: true, last_read_seq: 0n, last_read_at: null }]);
    const state = await provider.conversationState(CONV);
    expect(state?.members[0]).toMatchObject({ lastReadSeq: 0, lastReadAt: null, muted: true });
  });
});
