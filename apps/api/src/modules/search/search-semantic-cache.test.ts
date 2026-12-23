import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';
import { Prisma } from '../../generated/prisma/client.js';

import type { EmbeddingProvider } from '../../core/ports/embedding-provider.port.js';
import type { RerankerProvider } from '../../core/ports/reranker-provider.port.js';
import type { SearchSqlParams } from './search-query.sql.js';
import {
  hydrateCachedSemanticRows,
  SearchSemanticCache,
  toRankedSemanticCacheItems,
} from './search-semantic-cache.js';
import { SearchSemanticService } from './search-semantic.service.js';

function baseParams(overrides: Partial<SearchSqlParams> = {}): SearchSqlParams {
  return {
    q: 'Договор поставки',
    likePrefix: 'Договор поставки%',
    digits: null,
    actorId: 'u1',
    enabledTypes: ['task', 'letter'],
    types: ['task', 'letter'],
    visibility: Prisma.sql`doc.author_id = ${'u1'}::uuid`,
    counterpartyIds: [],
    sort: 'relevance',
    cursor: null,
    limit: 20,
    ...overrides,
  };
}

describe('SearchSemanticCache (#1431)', () => {
  it('кэширует эмбеддинги с нормализацией регистра/пробелов и различает модели', () => {
    const cache = new SearchSemanticCache();
    expect(cache.getEmbedding('bge-m3', 'Договор')).toBeNull();

    cache.setEmbedding('bge-m3', '  Договор  ', [0.1, 0.2]);
    expect(cache.getEmbedding('bge-m3', 'договор')).toEqual([0.1, 0.2]);
    expect(cache.getEmbedding('other-model', 'договор')).toBeNull();
    cache.clear();
    expect(cache.getEmbedding('bge-m3', 'договор')).toBeNull();
  });

  it('изолирует отранжированную выдачу по actorId и pre-filter видимости', () => {
    const cache = new SearchSemanticCache();
    const p1 = baseParams();
    const entry = { items: [], lexCounts: [{ source_type: 'task' as const, cnt: 1, fts_cnt: 1 }] };

    cache.setRanked('bge-m3', p1, entry);
    expect(cache.getRanked('bge-m3', baseParams())).toMatchObject(entry);
    // Другой пользователь — промах кэша.
    expect(cache.getRanked('bge-m3', baseParams({ actorId: 'u2' }))).toBeNull();
    // Изменился pre-filter видимости того же пользователя — промах кэша.
    expect(
      cache.getRanked(
        'bge-m3',
        baseParams({ visibility: Prisma.sql`doc.author_id = ${'u1-new'}::uuid` }),
      ),
    ).toBeNull();
  });

  it('не кэширует контент документов и при гидратации отсекает удалённые/ставшие приватными строки', () => {
    const cachedItems = toRankedSemanticCacheItems([
      {
        source_type: 'task',
        source_id: 't1',
        title: 'Секрет 1',
        body: 'Конфиденциально',
        payload: { secret: true },
        source_created_at: new Date('2026-01-01T00:00:00Z'),
        author_id: 'u1',
        participant_ids: ['u1'],
        score_int: 90_000,
        exact_leg: true,
        fts_leg: true,
        trgm_leg: false,
        cp_leg: false,
        title_hit: true,
        body_hit: false,
        number_hit: false,
        recent_hit: true,
        body_headline: 'Секрет',
        relevance_score: 0.9,
      },
      {
        source_type: 'task',
        source_id: 't2',
        title: 'Открытая',
        body: 'Договор поставки кирпича',
        payload: {},
        source_created_at: new Date('2026-01-02T00:00:00Z'),
        author_id: 'u1',
        participant_ids: ['u1'],
        score_int: 80_000,
        exact_leg: false,
        fts_leg: true,
        trgm_leg: false,
        cp_leg: false,
        title_hit: false,
        body_hit: true,
        number_hit: false,
        recent_hit: false,
        body_headline: '',
        relevance_score: 0.8,
      },
    ]);
    // В кэше нет текста/заголовка/payload.
    expect('title' in cachedItems[0]!).toBe(false);
    expect('body' in cachedItems[0]!).toBe(false);
    expect('payload' in cachedItems[0]!).toBe(false);

    // БД вернула только t2 (t1 стала confidential или удалена).
    const hydrated = hydrateCachedSemanticRows(
      cachedItems,
      [
        {
          source_type: 'task',
          source_id: 't2',
          title: 'Открытая (свежая)',
          body: 'Договор поставки кирпича',
          payload: { number: 2 },
          source_created_at: new Date('2026-01-02T00:00:00Z'),
          author_id: 'u1',
          participant_ids: ['u1'],
          recent_hit: false,
        },
      ],
      'договор',
    );
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]?.source_id).toBe('t2');
    expect(hydrated[0]?.title).toBe('Открытая (свежая)');
    expect(hydrated[0]?.score_int).toBe(80_000);
  });

  it('кэширует пустой результат SearchSemanticService (emptyOutcome), исключая повторный GPU/SQL на 2-й странице fallback (#1807)', async () => {
    const repo = {
      search: vi.fn(async () => ({ rows: [], counts: [] })),
      findVectorCandidates: vi.fn(async () => []),
      findSemanticDocsByKeys: vi.fn(async () => []),
    };
    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-m3',
      dimensions: () => 2,
      embedDocuments: vi.fn(),
      embedQuery: vi.fn(async () => [1, 0]),
    };
    const reranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker',
      rerank: vi.fn(async () => []),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as PinoLogger;
    const service = new SearchSemanticService(repo as never, embeddings, reranker, logger);

    const first = await service.search(baseParams({ q: 'тщв' }));
    expect(first).toEqual({
      degraded: false,
      rows: [],
      total: 0,
      facetCounts: { task: 0, letter: 0 },
    });
    expect(embeddings.embedQuery).toHaveBeenCalledTimes(1);
    expect(repo.search).toHaveBeenCalledTimes(1);

    // Повторный запрос (например, 2-я страница с курсором) берёт пустой исход из кэша за 0 SQL и 0 GPU.
    const second = await service.search(
      baseParams({
        q: 'тщв',
        cursor: {
          kind: 'relevance',
          scoreInt: 50_000,
          type: 'task',
          id: '11111111-1111-4111-8111-111111111111',
        },
      }),
    );
    expect(second).toEqual({
      degraded: false,
      rows: [],
      total: 0,
      facetCounts: { task: 0, letter: 0 },
    });
    expect(embeddings.embedQuery).toHaveBeenCalledTimes(1);
    expect(repo.search).toHaveBeenCalledTimes(1);
  });
});
