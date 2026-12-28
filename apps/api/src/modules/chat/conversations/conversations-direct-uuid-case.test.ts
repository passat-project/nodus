import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { executeFindOrCreateDirect } from './conversation-direct.helper.js';
import { ConversationsWriteRepository } from './conversations-write.repository.js';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_F_LOWER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const USER_F_UPPER = USER_F_LOWER.toUpperCase();

/**
 * Unit-тесты нормализации регистра UUID в прямых беседах (#1916, W3-06-1):
 * предотвращает инверсию пары `user_min <= user_max` (PG 23514) и дубли `memberIds`.
 */
describe('Direct conversation UUID case normalization (#1916, W3-06-1)', () => {
  it('ConversationsWriteRepository.findOrCreateDirect приводит оба UUID к lowercase до сравнения пары', async () => {
    const queryCalls: Array<{ values: unknown[] }> = [];
    const execCalls: Array<{ values: unknown[] }> = [];
    const prisma = {
      $queryRaw: vi.fn(async (sql: { values: unknown[] }) => {
        queryCalls.push({ values: sql.values });
        // Первый SELECT пуст, INSERT возвращает id беседы.
        return queryCalls.length === 1 ? [] : [{ id: 'conv-direct-1' }];
      }),
      $executeRaw: vi.fn(async (sql: { values: unknown[] }) => {
        execCalls.push({ values: sql.values });
        return 2;
      }),
    };
    const repo = new ConversationsWriteRepository(prisma as never);

    const res = await repo.findOrCreateDirect(USER_A, USER_F_UPPER);

    expect(res).toEqual({ id: 'conv-direct-1', created: true });
    // SELECT: user_min = aaaa..., user_max = ffff... (а не FFFF... < aaaa...)
    expect(queryCalls[0]!.values).toEqual([USER_A, USER_F_LOWER]);
    // INSERT: created_by = aaaa..., user_min = aaaa..., user_max = ffff...
    expect(queryCalls[1]!.values.slice(2)).toEqual([USER_A, USER_A, USER_F_LOWER]);
    // addDirectMembers: создатель не скрыт (false), собеседник скрыт до первого сообщения (true)
    expect(execCalls[0]!.values).toEqual([
      'conv-direct-1',
      USER_A,
      'member',
      false,
      'conv-direct-1',
      USER_F_LOWER,
      'member',
      true,
    ]);
  });

  it('чат с самим собой при UPPERCASE peerId создаёт нескрытые «Заметки» (hidden = false)', async () => {
    const execCalls: Array<{ values: unknown[] }> = [];
    let calls = 0;
    const prisma = {
      $queryRaw: vi.fn(async () => (++calls === 1 ? [] : [{ id: 'conv-notes-1' }])),
      $executeRaw: vi.fn(async (sql: { values: unknown[] }) => {
        execCalls.push({ values: sql.values });
        return 1;
      }),
    };
    const repo = new ConversationsWriteRepository(prisma as never);

    await repo.findOrCreateDirect(USER_A, USER_A.toUpperCase());

    expect(execCalls[0]!.values).toEqual([
      'conv-notes-1',
      USER_A,
      'member',
      false,
      'conv-notes-1',
      USER_A,
      'member',
      false,
    ]);
  });

  it('executeFindOrCreateDirect нормализует peerId и дедуплицирует memberIds в событии', async () => {
    const tx = {} as TransactionClient;
    const writes = {
      findOrCreateDirect: vi.fn(async () => ({ id: 'conv-1', created: true })),
    };
    const txRunner = { run: vi.fn(async <T>(fn: (c: TransactionClient) => Promise<T>) => fn(tx)) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const userProfiles = {
      findRefs: vi.fn(async () => [{ id: USER_A, displayName: 'А', avatarUrl: null }]),
      filterActiveUserIds: vi.fn(async () => [USER_A]),
    };

    await executeFindOrCreateDirect(
      {
        writes: writes as never,
        txRunner: txRunner as never,
        eventBus: eventBus as never,
        userProfiles: userProfiles as never,
      },
      USER_A,
      USER_A.toUpperCase(),
    );

    expect(writes.findOrCreateDirect).toHaveBeenCalledWith(USER_A, USER_A, tx, true);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CHAT_EVENTS.CONVERSATION_CREATED,
      expect.objectContaining({
        createdBy: USER_A,
        memberIds: [USER_A],
      }),
      expect.objectContaining({ actorId: USER_A }),
    );
  });
});
