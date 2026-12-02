import { describe, expect, it, vi } from 'vitest';

import { MembershipReaderProvider } from './membership-reader.provider.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const L1 = '10000000-0000-4000-8000-000000000001';
const L2 = '10000000-0000-4000-8000-000000000002';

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
