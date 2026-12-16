import { describe, expect, it, vi } from 'vitest';

import { MembershipReaderProvider } from './membership-reader.provider.js';

describe('MembershipReaderProvider (#1624)', () => {
  it('conversationState возвращает тип, название и участников включая snoozed', async () => {
    const readAt = new Date('2026-12-16T10:00:00.000Z');
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ type: 'group', title: 'Проектный' }])
      .mockResolvedValueOnce([
        {
          user_id: 'u-1',
          muted: false,
          snoozed: true,
          following: true,
          last_read_seq: 12n,
          last_read_at: readAt,
        },
      ]);
    const provider = new MembershipReaderProvider({ $queryRaw: queryRaw } as never, {} as never);

    const state = await provider.conversationState('conv-1');
    expect(state).toEqual({
      type: 'group',
      title: 'Проектный',
      members: [
        {
          userId: 'u-1',
          muted: false,
          snoozed: true,
          following: true,
          lastReadSeq: 12,
          lastReadAt: '2026-12-16T10:00:00.000Z',
        },
      ],
    });
  });

  it('memberState возвращает точечное состояние участника или null при отсутствии', async () => {
    const readAt = new Date('2026-12-16T12:00:00.000Z');
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        {
          user_id: 'u-2',
          muted: true,
          snoozed: false,
          following: false,
          last_read_seq: 42n,
          last_read_at: readAt,
        },
      ])
      .mockResolvedValueOnce([]);
    const provider = new MembershipReaderProvider({ $queryRaw: queryRaw } as never, {} as never);

    await expect(provider.memberState('conv-1', 'u-2')).resolves.toEqual({
      userId: 'u-2',
      muted: true,
      snoozed: false,
      following: false,
      lastReadSeq: 42,
      lastReadAt: '2026-12-16T12:00:00.000Z',
    });
    await expect(provider.memberState('conv-1', 'u-missing')).resolves.toBeNull();
  });
});
