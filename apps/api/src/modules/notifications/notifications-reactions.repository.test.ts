import { describe, expect, it, vi } from 'vitest';

import { NotificationsRepository } from './notifications.repository.js';
import { NotificationsReactionsRepository } from './notifications-reactions.repository.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '33333333-3333-4333-8333-333333333333';
const MSG_ID = '44444444-4444-4444-8444-444444444444';
const ROOT_ID = '55555555-5555-4555-8555-555555555555';

describe('NotificationsReactionsRepository (#1845)', () => {
  it('удаляет непрочитанные реакции через starts_with и гасит реакции/упоминания с source_id', async () => {
    const prisma = { $queryRaw: vi.fn() };
    const tx = { $queryRaw: vi.fn() };
    const repo = new NotificationsReactionsRepository(prisma as never);

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'n-1' }]);
    expect(await repo.deleteUnreadReaction(USER_ID, MSG_ID, ACTOR_ID, '👍', tx as never)).toEqual([
      'n-1',
    ]);

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'n-2' }]);
    expect(
      await repo.markReactionsRead(
        USER_ID,
        CONV_ID,
        { all: true, threadRootId: ROOT_ID },
        tx as never,
      ),
    ).toEqual(['n-2']);

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'n-3' }]);
    expect(await repo.markReactionsRead(USER_ID, CONV_ID, { all: true }, tx as never)).toEqual([
      'n-3',
    ]);

    expect(await repo.markReactionsRead(USER_ID, CONV_ID, { messageIds: [] }, tx as never)).toEqual(
      [],
    );

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'n-4' }]);
    expect(
      await repo.markReactionsRead(USER_ID, CONV_ID, { messageIds: [MSG_ID] }, tx as never),
    ).toEqual(['n-4']);

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'n-5' }]);
    expect(await repo.markMentionsRead(USER_ID, CONV_ID, ROOT_ID, tx as never)).toEqual(['n-5']);

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'n-6' }]);
    expect(await repo.markMentionsRead(USER_ID, CONV_ID, null, tx as never)).toEqual(['n-6']);
  });

  it('NotificationsRepository.markReadBySource исключает kind <> chat.reaction (#1845)', async () => {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const repo = new NotificationsRepository(
      { $executeRaw: executeRaw } as never,
      {} as never,
      {} as never,
    );
    await repo.markReadBySource(USER_ID, CONV_ID, 25);
    const sqlArg = executeRaw.mock.calls[0]![0] as { strings?: readonly string[] };
    const sqlText = (sqlArg.strings ?? []).join(' ');
    expect(sqlText).toContain("kind <> 'chat.reaction'");
  });
});
