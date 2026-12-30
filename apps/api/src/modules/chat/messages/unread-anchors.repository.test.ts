import { describe, expect, it, vi } from 'vitest';

import { UnreadAnchorsRepository } from './unread-anchors.repository.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const MSG_ID = '22222222-2222-4222-8222-222222222222';
const ROOT_ID = '33333333-3333-4333-8333-333333333333';
const USER_A = '44444444-4444-4444-8444-444444444444';
const USER_B = '55555555-5555-4555-8555-555555555555';

function makeDb() {
  return {
    $executeRaw: vi.fn().mockResolvedValue(2),
    $queryRaw: vi.fn().mockResolvedValue([]),
  };
}

describe('UnreadAnchorsRepository (#1845)', () => {
  it('recordUnreadReaction и removeUnreadReaction игнорируют самореакцию и возвращают счётчик для чужой', async () => {
    const prisma = makeDb();
    const tx = makeDb();
    const repo = new UnreadAnchorsRepository(prisma as never);

    expect(
      await repo.recordUnreadReaction(
        {
          conversationId: CONV_ID,
          messageId: MSG_ID,
          threadRootId: null,
          recipientId: USER_A,
          reactorId: USER_A,
          emoji: '👍',
          messageSeq: 5n,
        },
        tx as never,
      ),
    ).toBe(0);
    expect(tx.$executeRaw).not.toHaveBeenCalled();

    tx.$queryRaw.mockResolvedValueOnce([{ count: 3 }]);
    expect(
      await repo.recordUnreadReaction(
        {
          conversationId: CONV_ID,
          messageId: MSG_ID,
          threadRootId: ROOT_ID,
          recipientId: USER_A,
          reactorId: USER_B,
          emoji: '👍',
          messageSeq: 5n,
        },
        tx as never,
      ),
    ).toBe(3);

    tx.$queryRaw.mockResolvedValueOnce([{ count: 2 }]);
    expect(
      await repo.removeUnreadReaction(CONV_ID, MSG_ID, USER_B, '👍', USER_A, tx as never),
    ).toBe(2);
    expect(
      await repo.removeUnreadReaction(CONV_ID, MSG_ID, USER_A, '👍', USER_A, tx as never),
    ).toBe(0);
  });

  it('threadReactionCounts и listAnchors собирают карту тредов и очередь якорей', async () => {
    const prisma = makeDb();
    const repo = new UnreadAnchorsRepository(prisma as never);

    prisma.$queryRaw.mockResolvedValueOnce([{ threadRootId: ROOT_ID, count: 4 }]);
    const map = await repo.threadReactionCounts(CONV_ID, USER_A);
    expect(map.get(ROOT_ID)).toBe(4);

    prisma.$queryRaw
      .mockResolvedValueOnce([{ messageId: MSG_ID, seq: 10n, threadRootId: null }])
      .mockResolvedValueOnce([{ messageId: MSG_ID, seq: 8n, threadRootId: ROOT_ID, count: 3 }]);
    const anchors = await repo.listAnchors(CONV_ID, USER_A);
    expect(anchors).toEqual({
      mentions: [{ messageId: MSG_ID, seq: 10, threadRootId: null }],
      reactions: [{ messageId: MSG_ID, seq: 8, threadRootId: ROOT_ID, count: 3 }],
      unreadReactionsCount: 3,
      unreadMentionsCount: 1,
    });
  });

  it('markReactionsRead, markMentionsRead, deleteByMessageIds и deleteByMember вызывают параметризованный SQL', async () => {
    const prisma = makeDb();
    const tx = makeDb();
    const repo = new UnreadAnchorsRepository(prisma as never);

    tx.$queryRaw.mockResolvedValue([{ count: 0 }]);
    expect(
      await repo.markReactionsRead(
        CONV_ID,
        USER_A,
        { all: true, threadRootId: ROOT_ID },
        tx as never,
      ),
    ).toEqual({ clearedCount: 2, unreadReactionsCount: 0 });
    expect(await repo.markReactionsRead(CONV_ID, USER_A, { all: true }, tx as never)).toEqual({
      clearedCount: 2,
      unreadReactionsCount: 0,
    });
    expect(
      await repo.markReactionsRead(CONV_ID, USER_A, { messageIds: [MSG_ID] }, tx as never),
    ).toEqual({ clearedCount: 2, unreadReactionsCount: 0 });

    expect(await repo.markMentionsRead(CONV_ID, USER_A, tx as never)).toBe(0);
    tx.$queryRaw.mockResolvedValueOnce([
      {
        unread_urgent: 0,
        unread_important: 1,
        unread_normal: 0,
        unread_quiet: 0,
        unread_mentions: 1,
      },
    ]);
    expect(await repo.markMentionsRead(CONV_ID, USER_A, tx as never, ROOT_ID)).toBe(1);
    await repo.deleteByMessageIds([], tx as never);
    await repo.deleteByMessageIds([MSG_ID], tx as never);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(6);
  });
});
