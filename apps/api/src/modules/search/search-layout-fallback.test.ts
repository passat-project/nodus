import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type SearchRequest } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { encodeSearchCursor } from './search-cursor.js';
import type { SearchResultRow } from './search.repository.js';
import { SearchService } from './search.service.js';

const ACTOR: AuthUser = {
  id: '00000000-0000-4000-8000-000000000010',
  email: 'user@nodus.by',
  displayName: 'Иван Иванов',
  permissions: [],
};

const ROW_NOD: SearchResultRow = {
  source_type: 'project',
  source_id: '00000000-0000-4000-8000-000000000201',
  title: 'Nodus Portal',
  body: 'Платформа nodus для проектной организации',
  payload: { code: 'NOD', status: 'active' },
  source_created_at: new Date('2026-12-01T10:00:00.000Z'),
  author_id: null,
  participant_ids: [],
  score_int: 100,
  exact_leg: true,
  fts_leg: true,
  trgm_leg: false,
  cp_leg: false,
  title_hit: true,
  body_hit: true,
  number_hit: false,
  recent_hit: false,
  body_headline: '',
};

/** Создаёт SearchService с моками зависимостей для проверки автосмены раскладки (#1807). */
function makeService(semanticSearch?: ReturnType<typeof vi.fn>) {
  const repo = {
    hasDocuments: vi.fn(async () => true),
    hasSearchTerms: vi.fn(async () => true),
    search: vi.fn(async () => ({
      rows: [] as SearchResultRow[],
      counts: [] as { source_type: string; cnt: number }[],
    })),
    sourceRefs: vi.fn(async () => []),
  };
  const analytics = { record: vi.fn() };
  const visibility = {
    build: vi.fn(async () => ({
      enabledTypes: ['letter', 'task', 'project', 'employee'] as const,
      sql: Prisma.sql`TRUE`,
    })),
  };
  const projects = {
    viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [] })),
    refsFor: vi.fn(async () => []),
  };
  const counterparties = {
    searchIds: vi.fn(async () => [] as string[]),
    refs: vi.fn(async () => []),
  };
  const users = { findRefs: vi.fn(async () => []) };
  const chat = { conversationRefs: vi.fn(async () => []) };
  const kb = { spaceMeta: vi.fn(async () => new Map()) };
  const semantic = semanticSearch ? { isAvailable: () => true, search: semanticSearch } : undefined;

  const service = new SearchService(
    repo as never,
    analytics as never,
    visibility as never,
    projects as never,
    counterparties as never,
    users as never,
    chat as never,
    kb as never,
    semantic as never,
  );
  return { service, repo, analytics, counterparties };
}

describe('SearchService — автосмена раскладки клавиатуры (#1807)', () => {
  it('делает fallback при 0 результатах (тщв → nod, фюзгя → a.puz), возвращает correctedQuery и пишет layout_switched в аналитику', async () => {
    const { service, repo, analytics, counterparties } = makeService();
    repo.search.mockResolvedValueOnce({ rows: [], counts: [] }).mockResolvedValueOnce({
      rows: [ROW_NOD],
      counts: [{ source_type: 'project', cnt: 1 }],
    });

    const request: SearchRequest = {
      q: 'тщв',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    };
    const res = await service.search(ACTOR, request);

    expect(res.correctedQuery).toBe('nod');
    expect(res.hint).toBeNull();
    expect(res.total).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(repo.search).toHaveBeenCalledTimes(2);
    expect(repo.search).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ q: 'nod', likePrefix: 'nod%' }),
    );
    expect(counterparties.searchIds).toHaveBeenCalledWith('nod', 20);
    expect(analytics.record).toHaveBeenCalledWith(
      ACTOR,
      request,
      expect.objectContaining({ total: 1, hint: 'layout_switched', mode: 'instant' }),
    );
  });

  it('пересчитывает digits при смене раскладки (GG-123 → ПП-123) и корректно переводит фюзгя → a.puz', async () => {
    const { service, repo } = makeService();
    repo.search
      .mockResolvedValueOnce({ rows: [], counts: [] })
      .mockResolvedValueOnce({ rows: [ROW_NOD], counts: [{ source_type: 'project', cnt: 1 }] });

    const res1 = await service.search(ACTOR, {
      q: 'GG-123',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    });
    expect(res1.correctedQuery).toBe('ПП-123');
    expect(repo.search).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ q: 'ПП-123', digits: '123' }),
    );

    repo.search.mockReset();
    repo.search
      .mockResolvedValueOnce({ rows: [], counts: [] })
      .mockResolvedValueOnce({ rows: [ROW_NOD], counts: [{ source_type: 'project', cnt: 1 }] });

    const res2 = await service.search(ACTOR, {
      q: 'фюзгя',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    });
    expect(res2.correctedQuery).toBe('a.puz');
    expect(repo.search).toHaveBeenNthCalledWith(2, expect.objectContaining({ q: 'a.puz' }));
  });

  it('не запускает fallback, если в других типах есть совпадения (клик по пустой вкладке типа)', async () => {
    const { service, repo } = makeService();
    repo.search.mockResolvedValueOnce({
      rows: [],
      counts: [{ source_type: 'letter', cnt: 5 }],
    });

    const res = await service.search(ACTOR, {
      q: 'договор',
      types: ['employee'],
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    });

    expect(res.correctedQuery).toBeUndefined();
    expect(res.total).toBe(0);
    expect(res.facets.types.letter).toBe(5);
    expect(repo.search).toHaveBeenCalledTimes(1);
  });

  it('пробует альтернативную раскладку, если исходный запрос состоял из стоп-слов', async () => {
    const { service, repo } = makeService();
    repo.hasSearchTerms.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    repo.search.mockResolvedValueOnce({
      rows: [ROW_NOD],
      counts: [{ source_type: 'project', cnt: 1 }],
    });

    const res = await service.search(ACTOR, {
      q: 'по',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    });

    expect(res.correctedQuery).toBe('gj');
    expect(res.hint).toBeNull();
    expect(res.total).toBe(1);
  });

  it('не запускает fallback при SEARCH_TIMEOUT (504) и мягко гасит таймаут самого fallback', async () => {
    const { service, repo } = makeService();
    const timeoutErr = new DomainException(ErrorCode.SEARCH_TIMEOUT, 'timeout');
    repo.search.mockRejectedValueOnce(timeoutErr);

    await expect(
      service.search(ACTOR, { q: 'тщв', mode: 'instant', sort: 'relevance', limit: 20 }),
    ).rejects.toBe(timeoutErr);
    expect(repo.search).toHaveBeenCalledTimes(1);

    repo.search.mockReset();
    repo.search.mockResolvedValueOnce({ rows: [], counts: [] }).mockRejectedValueOnce(timeoutErr);

    const safeEmpty = await service.search(ACTOR, {
      q: 'тщв',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    });
    expect(safeEmpty.total).toBe(0);
    expect(safeEmpty.correctedQuery).toBeUndefined();
  });

  it('не запускает fallback при отменённом сигнале или цифровом запросе', async () => {
    const { service, repo } = makeService();
    const controller = new AbortController();
    controller.abort();

    await service.search(
      ACTOR,
      { q: 'тщв', mode: 'instant', sort: 'relevance', limit: 20 },
      controller.signal,
    );
    expect(repo.search).toHaveBeenCalledTimes(1);

    repo.search.mockClear();
    await service.search(ACTOR, { q: '12345', mode: 'instant', sort: 'relevance', limit: 20 });
    expect(repo.search).toHaveBeenCalledTimes(1);
  });

  it('в mode=semantic при 0 результатах пробует дешёвый instant-fallback без повтора GPU', async () => {
    const semanticSearch = vi.fn(async () => ({
      degraded: false,
      rows: [],
      total: 0,
      facetCounts: {},
    }));
    const { service, repo } = makeService(semanticSearch);
    repo.search.mockResolvedValueOnce({
      rows: [ROW_NOD],
      counts: [{ source_type: 'project', cnt: 1 }],
    });

    const res = await service.search(ACTOR, {
      q: 'тщв',
      mode: 'semantic',
      sort: 'relevance',
      limit: 20,
    });

    expect(semanticSearch).toHaveBeenCalledTimes(1);
    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(res.mode).toBe('instant');
    expect(res.correctedQuery).toBe('nod');
    expect(res.total).toBe(1);
  });

  it('в mode=semantic сохраняет cursor при догрузке 2-й страницы instant-fallback (без зацикливания)', async () => {
    const semanticSearch = vi.fn(async () => ({
      degraded: false,
      rows: [],
      total: 0,
      facetCounts: {},
    }));
    const { service, repo } = makeService(semanticSearch);
    repo.search.mockResolvedValueOnce({
      rows: [ROW_NOD],
      counts: [{ source_type: 'project', cnt: 21 }],
    });
    const cursor = encodeSearchCursor(ROW_NOD, 'relevance');

    const res = await service.search(ACTOR, {
      q: 'тщв',
      mode: 'semantic',
      sort: 'relevance',
      limit: 20,
      cursor,
    });

    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(repo.search).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: expect.objectContaining({ id: ROW_NOD.source_id }) }),
    );
    expect(res.correctedQuery).toBe('nod');
    expect(res.nextCursor).toBeNull();
  });

  it('в mode=semantic не запускает fallback при клике по пустой вкладке, если в других типах есть фасеты', async () => {
    const semanticSearch = vi.fn(async () => ({
      degraded: false,
      rows: [],
      total: 0,
      facetCounts: { letter: 4, task: 0 },
    }));
    const { service, repo } = makeService(semanticSearch);

    const res = await service.search(ACTOR, {
      q: 'договор',
      types: ['task'],
      mode: 'semantic',
      sort: 'relevance',
      limit: 20,
    });

    expect(repo.search).not.toHaveBeenCalled();
    expect(res.mode).toBe('semantic');
    expect(res.correctedQuery).toBeUndefined();
    expect(res.facets.types.letter).toBe(4);
  });
});
