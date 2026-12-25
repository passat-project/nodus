import { describe, expect, it, vi } from 'vitest';

import { MessagesReadStateRepository } from './messages-read-state.repository.js';
import { ThreadReadsRepository } from './thread-reads.repository.js';

/**
 * Юнит-проверки SQL-гвардов квитанций (#1516):
 * - пустой seq (<= 0n) не трогает БД;
 * - догон правок ограничен `msg.seq <= upToSeq` и областью чтения;
 * - возвращается фактическое время из БД (`last_feed_read_at` / `thread_reads.last_read_at`);
 * - чтение `thread_reads` фильтруется по действующим `conversation_members`.
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER = '00000000-0000-4000-8000-0000000000u1';
const ROOT = '00000000-0000-4000-8000-0000000000r1';

function sqlText(arg: unknown): string {
  const q = arg as { strings?: readonly string[] };
  return q.strings ? q.strings.join('?') : String(arg);
}

describe('MessagesReadStateRepository (#1516)', () => {
  it('lockMembership берёт FOR UPDATE по (conversation_id, user_id)', async () => {
    const repo = new MessagesReadStateRepository();
    const tx = { $queryRaw: vi.fn().mockResolvedValueOnce([{ user_id: USER }]) };
    const locked = await repo.lockMembership(CONV, USER, tx as never);
    expect(locked).toBe(true);
    expect(sqlText(tx.$queryRaw.mock.calls[0]?.[0])).toContain('FOR UPDATE');
  });

  it('upToSeq <= 0n не выполняет SQL и возвращает advanced=false', async () => {
    const repo = new MessagesReadStateRepository();
    const tx = { $queryRaw: vi.fn() };
    const res = await repo.advanceReadCursor(CONV, USER, 0n, tx as never, { feed: true });
    expect(res).toEqual({ advanced: false, lastReadAt: null });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('квитанция ленты ограничивает догон правок по msg.seq <= seq и возвращает БД-время', async () => {
    const repo = new MessagesReadStateRepository();
    const feedAt = new Date('2026-12-14T10:00:00Z');
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ last_feed_read_seq: 5n, last_feed_read_at: feedAt }]),
    };

    const res = await repo.advanceReadCursor(CONV, USER, 5n, tx as never, { feed: true });
    expect(res).toEqual({ advanced: true, lastReadAt: feedAt });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(sqlText(tx.$queryRaw.mock.calls[0]?.[0])).toContain('AND msg.seq <=');
    expect(sqlText(tx.$queryRaw.mock.calls[0]?.[0])).toContain('AND msg.thread_root_id IS NULL');
    expect(sqlText(tx.$queryRaw.mock.calls[0]?.[0])).toContain('AND NOT msg.obliterated');
    expect(sqlText(tx.$queryRaw.mock.calls[1]?.[0])).toContain('AND msg.seq <=');
    expect(sqlText(tx.$queryRaw.mock.calls[1]?.[0])).toContain('AND NOT msg.obliterated');
  });

  it('квитанция треда фильтрует догон правок строго по thread_root_id и не трогает курсор ленты', async () => {
    const repo = new MessagesReadStateRepository();
    const readAt = new Date('2026-12-14T11:00:00Z');
    const tx = {
      $queryRaw: vi.fn().mockResolvedValueOnce([{ last_read_seq: 9n, last_read_at: readAt }]),
    };

    const res = await repo.advanceReadCursor(CONV, USER, 9n, tx as never, {
      feed: false,
      threadRootId: ROOT,
    });
    expect(res).toEqual({ advanced: true, lastReadAt: readAt });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(tx.$queryRaw.mock.calls[0]?.[0])).toContain('AND msg.thread_root_id =');
    expect(sqlText(tx.$queryRaw.mock.calls[0]?.[0])).toContain('AND msg.seq <=');
    expect(sqlText(tx.$queryRaw.mock.calls[0]?.[0])).toContain('AND NOT msg.obliterated');
  });

  it('findFirstReaderNotifyAuthorId проверяет членство автора, отсутствие других читателей и игнорирует upToSeq <= 0 (#1880)', async () => {
    const repo = new MessagesReadStateRepository();
    const readAt = new Date('2026-12-25T11:46:00Z');
    const txEmpty = { $queryRaw: vi.fn() };
    expect(await repo.findFirstReaderNotifyAuthorId(CONV, USER, 0n, readAt, txEmpty as never)).toBe(
      null,
    );
    expect(txEmpty.$queryRaw).not.toHaveBeenCalled();

    const AUTHOR = '00000000-0000-4000-8000-0000000000a9';
    const tx = { $queryRaw: vi.fn().mockResolvedValueOnce([{ author_id: AUTHOR }]) };
    const authorId = await repo.findFirstReaderNotifyAuthorId(CONV, USER, 12n, readAt, tx as never);
    expect(authorId).toBe(AUTHOR);
    const sql = sqlText(tx.$queryRaw.mock.calls[0]?.[0]);
    expect(sql).toContain('WHERE lm.author_id <>');
    expect(sql).toContain('AND EXISTS (');
    expect(sql).toContain('AND NOT EXISTS (');
    expect(sql).toContain('other.last_feed_read_seq >= lm.seq');
  });
});

describe('ThreadReadsRepository (#1516)', () => {
  it('upToSeq <= 0n не выполняет SQL и возвращает advanced=false', async () => {
    const prisma = { $queryRaw: vi.fn() };
    const repo = new ThreadReadsRepository(prisma as never);
    const res = await repo.advance(ROOT, USER, 0n);
    expect(res).toEqual({ advanced: false, lastReadAt: null });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('advance фильтрует догон правок по msg.seq <= seq и возвращает БД-время', async () => {
    const at = new Date('2026-12-14T12:00:00Z');
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValueOnce([{ last_read_seq: 12n, last_read_at: at }]),
    };
    const repo = new ThreadReadsRepository(prisma as never);
    const res = await repo.advance(ROOT, USER, 12n);
    expect(res).toEqual({ advanced: true, lastReadAt: at });
    expect(sqlText(prisma.$queryRaw.mock.calls[0]?.[0])).toContain('AND msg.seq <=');
    expect(sqlText(prisma.$queryRaw.mock.calls[0]?.[0])).toContain('AND NOT msg.obliterated');
  });

  it('readCursorsFor фильтрует читателей по действующим conversation_members', async () => {
    const at = new Date('2026-12-14T12:05:00Z');
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          { threadRootId: ROOT, userId: USER, lastReadSeq: 12n, lastReadAt: at },
        ]),
    };
    const repo = new ThreadReadsRepository(prisma as never);
    const map = await repo.readCursorsFor([ROOT]);
    expect(sqlText(prisma.$queryRaw.mock.calls[0]?.[0])).toContain(
      'INNER JOIN conversation_members',
    );
    expect(map.get(ROOT)).toEqual([{ userId: USER, lastReadSeq: 12n, lastReadAt: at }]);
  });
});
