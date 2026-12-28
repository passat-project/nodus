import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { SearchSqlParams } from './search-query.sql.js';
import { SearchRepository } from './search.repository.js';

const CONV_ID = '55555555-5555-4555-8555-555555555555';

const baseParams = (overrides: Partial<SearchSqlParams> = {}): SearchSqlParams => ({
  q: 'etrov',
  likePrefix: 'etrov%',
  digits: null,
  actorId: '11111111-1111-4111-8111-111111111111',
  enabledTypes: ['message'],
  types: ['message'],
  visibility: Prisma.sql`doc.acl_kind = 'conversation'`,
  conversationId: CONV_ID,
  counterpartyIds: [],
  sort: 'newest',
  cursor: null,
  limit: 20,
  ...overrides,
});

describe('SearchRepository — hasExactSearchTerms и searchConversationSubstring (#1964)', () => {
  it('hasExactSearchTerms сразу возвращает true для составных литералов и спрашивает numnode для слов', async () => {
    const $queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ n: 0 }])
      .mockResolvedValueOnce([{ n: 1 }]);
    const repo = new SearchRepository({ $queryRaw } as never);

    expect(await repo.hasExactSearchTerms('a.puz')).toBe(true);
    expect($queryRaw).not.toHaveBeenCalled();

    expect(await repo.hasExactSearchTerms('так')).toBe(false);
    expect(await repo.hasExactSearchTerms('смета')).toBe(true);
    expect($queryRaw).toHaveBeenCalledTimes(2);
  });

  it('searchConversationSubstring возвращает пустой результат без conversationId или без валидных токенов', async () => {
    const $transaction = vi.fn();
    const repo = new SearchRepository({ $transaction } as never);

    expect(
      await repo.searchConversationSubstring(baseParams({ conversationId: undefined })),
    ).toEqual({ rows: [], counts: [] });
    expect(await repo.searchConversationSubstring(baseParams({ q: '"точная фраза"' }))).toEqual({
      rows: [],
      counts: [],
    });
    expect($transaction).not.toHaveBeenCalled();
  });

  it('searchConversationSubstring выполняет count + page в транзакции с таймаутом и маппит 57014 в SEARCH_TIMEOUT', async () => {
    const tx = {
      $executeRawUnsafe: vi.fn().mockResolvedValue(0),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ source_type: 'message', cnt: 1, fts_cnt: 0, att_fts_cnt: 0 }])
        .mockResolvedValueOnce([{ source_id: 'msg-1', source_type: 'message' }]),
    };
    const prisma = {
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const repo = new SearchRepository(prisma as never);

    const hit = await repo.searchConversationSubstring(baseParams());
    expect(hit.counts).toHaveLength(1);
    expect(hit.rows).toHaveLength(1);
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith("SET LOCAL statement_timeout = '1500ms'");

    // Пустой count пропускает page-запрос.
    tx.$queryRaw.mockReset().mockResolvedValueOnce([]);
    const empty = await repo.searchConversationSubstring(baseParams());
    expect(empty).toEqual({ rows: [], counts: [] });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);

    // Таймаут транзакции переводится в DomainException(SEARCH_TIMEOUT).
    tx.$queryRaw
      .mockReset()
      .mockRejectedValueOnce(
        Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
      );
    await expect(repo.searchConversationSubstring(baseParams())).rejects.toMatchObject({
      code: ErrorCode.SEARCH_TIMEOUT,
    });
    expect(new DomainException(ErrorCode.SEARCH_TIMEOUT, 't').code).toBe(ErrorCode.SEARCH_TIMEOUT);
  });
});
