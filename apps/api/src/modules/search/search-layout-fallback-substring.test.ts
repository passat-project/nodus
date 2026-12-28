import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { trySearchLayoutFallback } from './search-layout-fallback.helper.js';
import type { SearchSqlParams } from './search-query.sql.js';

const CONV_ID = '55555555-5555-4555-8555-555555555555';

const baseParams = (): SearchSqlParams => ({
  q: 'уекщм',
  likePrefix: 'уекщм%',
  digits: null,
  actorId: '11111111-1111-4111-8111-111111111111',
  enabledTypes: ['message'],
  types: ['message'],
  visibility: Prisma.sql`TRUE`,
  conversationId: CONV_ID,
  counterpartyIds: [],
  sort: 'newest',
  cursor: null,
  limit: 20,
});

describe('trySearchLayoutFallback — подстроковый fallback внутри беседы (#1964)', () => {
  it('добирает подстроку в переключённой раскладке внутри беседы, если FTS дал 0', async () => {
    const repo = {
      hasSearchTerms: vi.fn(async () => true),
      hasExactSearchTerms: vi.fn(async () => true),
      search: vi.fn(async () => ({ rows: [], counts: [] })),
      searchConversationSubstring: vi.fn(async () => ({
        rows: [{ source_type: 'message', source_id: 'm1' }],
        counts: [{ source_type: 'message', cnt: 1, fts_cnt: 0, att_fts_cnt: 0 }],
      })),
    };
    const counterparties = { searchIds: vi.fn(async () => []) };

    const res = await trySearchLayoutFallback(
      { repo: repo as never, counterparties: counterparties as never },
      baseParams(),
      false,
    );

    expect(res?.correctedQuery).toBe('etrov');
    expect(repo.searchConversationSubstring).toHaveBeenCalledTimes(1);
    expect(res?.counts.get('message')).toBe(1);
  });

  it('мягко гасит SEARCH_TIMEOUT от подстрокового fallback при смене раскладки', async () => {
    const repo = {
      hasSearchTerms: vi.fn(async () => true),
      hasExactSearchTerms: vi.fn(async () => true),
      search: vi.fn(async () => ({ rows: [], counts: [] })),
      searchConversationSubstring: vi.fn(async () => {
        throw new DomainException(ErrorCode.SEARCH_TIMEOUT, 'timeout');
      }),
    };
    const counterparties = { searchIds: vi.fn(async () => []) };

    const res = await trySearchLayoutFallback(
      { repo: repo as never, counterparties: counterparties as never },
      baseParams(),
      false,
    );
    expect(res).toBeNull();
  });
});
