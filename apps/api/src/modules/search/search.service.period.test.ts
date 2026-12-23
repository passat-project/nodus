import type { AuthUser } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import { encodeSearchCursor } from './search-cursor.js';
import { SearchService } from './search.service.js';

/** Проверяет разбор границ периода `from`/`to` (календарная дата UTC и точный ISO-момент, #1264). */
describe('SearchService: разбор границ периода from/to и fallback курсора (#1264)', () => {
  /** Создаёт экземпляр SearchService с минимальными моками всех 8 портов. */
  const makeService = (semantic?: {
    isAvailable: () => boolean;
    search: ReturnType<typeof vi.fn>;
  }) => {
    const repo = {
      search: vi.fn<
        (params: {
          from?: Date;
          toExclusive?: Date;
          cursor?: unknown;
          excludeConfidential?: boolean;
        }) => Promise<{
          rows: never[];
          counts: Array<{ source_type: string; cnt: number }>;
        }>
      >(async () => ({
        rows: [],
        // Ненулевой фасет имитирует успешную выдачу, чтобы не запускать fallback раскладки (#1807).
        counts: [{ source_type: 'task', cnt: 1 }],
      })),
      hasDocuments: vi.fn(async () => true),
      hasSearchTerms: vi.fn(async () => true),
      sourceRefs: vi.fn(async () => []),
    };
    const service = new SearchService(
      repo as never,
      { record: vi.fn(async () => undefined) } as never,
      {
        build: vi.fn(async () => ({ enabledTypes: ['task'], sql: Prisma.sql`TRUE` })),
      } as never,
      { refsFor: vi.fn(async () => []) } as never,
      { searchIds: vi.fn(async () => []), refs: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
      { conversationRefs: vi.fn(async () => []) } as never,
      { spaceMeta: vi.fn(async () => new Map()) } as never,
      semantic as never,
    );
    return { service, repo };
  };

  /** Тестовый пользователь портала для вызовов SearchService. */
  const actor: AuthUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'tester@nodus.by',
    displayName: 'Тестовый пользователь',
    permissions: [],
  };

  it('принимает ISO-datetime (локальная полночь в UTC) и календарную дату YYYY-MM-DD', async () => {
    const { service, repo } = makeService();

    await service.search(actor, {
      q: 'трубы',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
      from: '2026-12-04T21:00:00.000Z',
      to: '2026-12-05T21:00:00.000Z',
    });
    const isoCall = repo.search.mock.calls[0]?.[0];
    expect(isoCall?.from?.toISOString()).toBe('2026-12-04T21:00:00.000Z');
    expect(isoCall?.toExclusive?.toISOString()).toBe('2026-12-05T21:00:00.000Z');

    await service.search(actor, {
      q: 'трубы',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
      from: '2026-12-05',
      to: '2026-12-05',
    });
    const dateCall = repo.search.mock.calls[1]?.[0];
    expect(dateCall?.from?.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    // Календарная дата `to` включительная → toExclusive = следующий UTC-день.
    expect(dateCall?.toExclusive?.toISOString()).toBe('2026-12-06T00:00:00.000Z');
  });

  it('при деградации semantic → instant сбрасывает курсор', async () => {
    const { service, repo } = makeService({
      isAvailable: () => true,
      search: vi.fn(async () => ({ degraded: true, rows: [], total: 0, facetCounts: {} })),
    });

    const validCursor = encodeSearchCursor(
      {
        source_type: 'task',
        source_id: '22222222-2222-4222-8222-222222222222',
        score_int: 90_000,
        source_created_at: new Date('2026-12-05T00:00:00.000Z'),
      } as never,
      'relevance',
    );
    const response = await service.search(actor, {
      q: 'трубы',
      mode: 'semantic',
      sort: 'relevance',
      limit: 20,
      cursor: validCursor,
    });

    expect(response.mode).toBe('instant');
    expect(response.degradedToInstant).toBe(true);
    expect(repo.search.mock.calls[0]?.[0]?.cursor).toBeNull();
  });

  it('пробрасывает excludeConfidential в repo.search (false по умолчанию, true для ИИ, #1277)', async () => {
    const { service, repo } = makeService();

    await service.search(actor, {
      q: 'договор',
      mode: 'instant',
      sort: 'relevance',
      limit: 10,
    });
    expect(repo.search.mock.calls[0]?.[0]?.excludeConfidential).toBe(false);

    await service.search(actor, {
      q: 'договор',
      mode: 'instant',
      sort: 'relevance',
      limit: 10,
      excludeConfidential: true,
    });
    expect(repo.search.mock.calls[1]?.[0]?.excludeConfidential).toBe(true);
  });
});
