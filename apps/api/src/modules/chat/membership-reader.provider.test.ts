import { describe, expect, it, vi } from 'vitest';

import { MembershipReaderProvider } from './membership-reader.provider.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER = '00000000-0000-4000-8000-0000000000a1';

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
