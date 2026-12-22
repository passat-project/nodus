import { describe, expect, it, vi } from 'vitest';

import { SearchAnalyticsRepository } from './search-analytics.repository.js';

describe('SearchAnalyticsRepository', () => {
  it('корректно разбирает как YYYY-MM-DD, так и полный ISO-момент с T без Invalid Date (#1269)', async () => {
    const create = vi.fn(async () => undefined);
    const prisma = { searchQuery: { create } };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const repo = new SearchAnalyticsRepository(prisma as never, logger as never);

    repo.record(
      { id: 'u-1' } as never,
      {
        q: 'смета',
        mode: 'instant',
        from: '2026-12-05T21:00:00.000Z',
        to: '2026-12-06',
        sort: 'relevance',
        limit: 20,
      } as never,
      { total: 3, tookMs: 12, hint: null, mode: 'instant' },
    );

    expect(create).toHaveBeenCalledTimes(1);
    const payload = (
      create.mock.calls[0] as unknown as [{ data: { periodFrom: Date; periodTo: Date } }]
    )[0].data;
    expect(payload.periodFrom).toBeInstanceOf(Date);
    expect(payload.periodFrom.toISOString()).toBe('2026-12-05T21:00:00.000Z');
    expect(payload.periodTo).toBeInstanceOf(Date);
    expect(payload.periodTo.toISOString()).toBe('2026-12-06T00:00:00.000Z');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('фиксирует hint="timeout" с resultCount=0 при падении по SEARCH_TIMEOUT (#1774)', () => {
    const create = vi.fn(async () => undefined);
    const prisma = { searchQuery: { create } };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const repo = new SearchAnalyticsRepository(prisma as never, logger as never);

    repo.record(
      { id: 'u-1' } as never,
      { q: 'подарок', mode: 'instant', sort: 'relevance', limit: 20 } as never,
      { total: 0, tookMs: 3012, hint: 'timeout', mode: 'instant' },
    );

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'u-1',
        query: 'подарок',
        resultCount: 0,
        tookMs: 3012,
        mode: 'instant',
        hint: 'timeout',
      }),
    });
  });
});
