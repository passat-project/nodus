import { describe, expect, it, vi } from 'vitest';

import { ChannelThreadsRepository } from './channel-threads.repository.js';

const CONV = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-000000000010';

function flattenSql(callArg: { strings?: readonly string[] }): string {
  return (callArg.strings ?? []).join(' ');
}

describe('ChannelThreadsRepository (#1955)', () => {
  it('для scope=mine при isMember=false сразу возвращает пустой массив без запроса в БД', async () => {
    const prisma = { $queryRaw: vi.fn() };
    const repo = new ChannelThreadsRepository(prisma as never);

    const rows = await repo.listThreads({
      conversationId: CONV,
      userId: USER,
      isMember: false,
      scope: 'mine',
      limit: 20,
    });

    expect(rows).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('строит SQL для scope=mine, scope=all и cursorSeq', async () => {
    const prisma = { $queryRaw: vi.fn().mockResolvedValue([]) };
    const repo = new ChannelThreadsRepository(prisma as never);

    await repo.listThreads({
      conversationId: CONV,
      userId: USER,
      isMember: true,
      scope: 'mine',
      limit: 15,
    });
    const mineSql = flattenSql(prisma.$queryRaw.mock.calls[0]![0]);
    expect(mineSql).toContain('WITH active_threads AS');
    expect(mineSql).toContain('JOIN thread_participants tp');
    expect(mineSql).toContain('ORDER BY MAX(r.seq) DESC');
    expect(mineSql).toContain('ORDER BY at.last_reply_seq DESC');

    await repo.listThreads({
      conversationId: CONV,
      userId: USER,
      isMember: true,
      scope: 'all',
      cursorSeq: 99n,
      limit: 15,
    });
    const allSql = flattenSql(prisma.$queryRaw.mock.calls[1]![0]);
    expect(allSql).toContain('LEFT JOIN thread_participants tp');
    expect(allSql).toContain('HAVING MAX(r.seq) <');

    await repo.listThreads({
      conversationId: CONV,
      userId: USER,
      isMember: false,
      scope: 'all',
      limit: 15,
    });
    const readerSql = flattenSql(prisma.$queryRaw.mock.calls[2]![0]);
    expect(readerSql).toContain('WHERE false');
  });
});
