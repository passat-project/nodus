import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';

import { Prisma } from '../../generated/prisma/client.js';
import type { EmbeddingProvider } from '../../core/ports/embedding-provider.port.js';
import type { RerankerProvider } from '../../core/ports/reranker-provider.port.js';
import type { SearchSqlParams } from './search-query.sql.js';
import type { SearchResultRow } from './search.repository.js';
import { SearchSemanticService } from './search-semantic.service.js';
import { SearchService } from './search.service.js';

const NOW = new Date('2026-12-05T12:00:00.000Z');
const TASK_ID = '11111111-1111-4111-8111-111111111111';
const KB_ID = '22222222-2222-4222-8222-222222222222';
const NOISE_ID = '33333333-3333-4333-8333-333333333333';
const FILE_ID = '44444444-4444-4444-8444-444444444444';

function baseRow(overrides: Partial<SearchResultRow>): SearchResultRow {
  return {
    source_type: 'task',
    source_id: TASK_ID,
    title: 'Согласовать фундамент корпуса Б',
    body: 'Проверить расчёт свайного поля',
    payload: { number: 42, projectId: null, deadline: null },
    source_created_at: NOW,
    author_id: null,
    participant_ids: [],
    score_int: 80_000,
    exact_leg: false,
    fts_leg: true,
    trgm_leg: false,
    cp_leg: false,
    title_hit: true,
    body_hit: true,
    number_hit: false,
    recent_hit: true,
    body_headline: '',
    ...overrides,
  };
}

function baseSqlParams(overrides: Partial<SearchSqlParams> = {}): SearchSqlParams {
  return {
    q: 'расчёт свайного поля',
    likePrefix: 'расчёт%',
    digits: null,
    actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    enabledTypes: ['task', 'kb_page', 'letter'],
    types: ['task', 'kb_page', 'letter'],
    visibility: Prisma.sql`true`,
    counterpartyIds: [],
    sort: 'relevance',
    cursor: null,
    limit: 20,
    ...overrides,
  };
}

describe('SearchSemanticService (#1252)', () => {
  it('объединяет FTS-сущность без вектора и векторную статью БЗ, калибрует relevanceScore и отсекает шум Confidence Gate', async () => {
    const lexRow = baseRow({ source_type: 'task', source_id: TASK_ID });
    const repo = {
      search: vi.fn(async () => ({
        rows: [lexRow],
        counts: [
          { source_type: 'task', cnt: 1, fts_cnt: 1 },
          { source_type: 'letter', cnt: 2, fts_cnt: 2 },
        ],
      })),
      findVectorCandidates: vi.fn(async () => [
        {
          sourceType: 'kb_page' as const,
          sourceId: KB_ID,
          fileId: FILE_ID,
          page: 5,
          headingSlug: null,
          headingPath: null,
          contextPrefix: '[БЗ · Регламент · сваи.pdf · стр. 5/10]',
          content: 'Методика расчёта несущей способности свайного фундамента.',
          similarity: 0.91,
          fileKind: 'pdf',
        },
        {
          sourceType: 'kb_page' as const,
          sourceId: NOISE_ID,
          fileId: null,
          page: null,
          headingSlug: 'noise',
          headingPath: 'Шум',
          contextPrefix: '[БЗ · Шум]',
          content: 'Нерелевантная статья о корпоративе.',
          similarity: 0.42,
          fileKind: null,
        },
      ]),
      findSemanticDocsByKeys: vi.fn(async () => [
        {
          source_type: 'kb_page' as const,
          source_id: KB_ID,
          title: 'Регламент по сваям',
          body: 'Методика расчёта свай',
          payload: { spaceId: '55555555-5555-4555-8555-555555555555', pathLabel: 'Нормы' },
          source_created_at: NOW,
          author_id: null,
          participant_ids: [],
          recent_hit: false,
        },
        {
          source_type: 'kb_page' as const,
          source_id: NOISE_ID,
          title: 'Корпоративные мероприятия',
          body: 'Праздники',
          payload: { spaceId: '55555555-5555-4555-8555-555555555555', pathLabel: 'HR' },
          source_created_at: NOW,
          author_id: null,
          participant_ids: [],
          recent_hit: false,
        },
      ]),
    };
    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B-Q4_K_M',
      dimensions: () => 1024,
      embedDocuments: vi.fn(),
      embedQuery: vi.fn(async () => [0.6, 0.8]),
    };
    const reranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker-v2-m3-Q8_0',
      // RRF tie-breaker `kb_page < task`: [KB_ID, TASK_ID, NOISE_ID].
      rerank: vi.fn(async () => [0.946, 0.812, 0.14]),
    };
    const files = {
      refs: vi.fn(async () => [
        { id: FILE_ID, name: 'сваи.pdf', mime: 'application/pdf', size: 100 },
      ]),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() } as unknown as PinoLogger;

    const service = new SearchSemanticService(
      repo as never,
      embeddings,
      reranker,
      logger,
      files as never,
    );

    const out = await service.search(baseSqlParams());
    expect(out.degraded).toBe(false);
    if (!out.degraded) {
      expect(out.total).toBe(2);
      expect(out.rows.map((r) => r.source_id)).toEqual([KB_ID, TASK_ID]);
      expect(out.rows[0]?.relevance_score).toBe(0.95);
      expect(out.rows[0]?.match_source).toBe('attachment_pdf');
      expect(out.rows[0]?.match_meta).toEqual({ page: 5, fileName: 'сваи.pdf' });
      expect(out.rows[1]?.relevance_score).toBe(0.81);
      expect(out.rows[1]?.match_source).toBe('title');
      expect(out.facetCounts).toEqual({ task: 1, kb_page: 1, letter: 0 });
    }
    expect(repo.search).toHaveBeenCalledWith(
      expect.objectContaining({ excludeConfidential: true }),
    );
    expect(repo.findVectorCandidates).toHaveBeenCalledTimes(1);

    // Курсорная пагинация отсекает уже выданный верхний результат.
    const paged = await service.search(
      baseSqlParams({
        cursor: { kind: 'relevance', scoreInt: 95_000, type: 'kb_page', id: KB_ID },
        limit: 1,
      }),
    );
    expect(paged.degraded).toBe(false);
    if (!paged.degraded) {
      expect(paged.rows.map((r) => r.source_id)).toEqual([TASK_ID]);
    }
  });

  it('возвращает degraded: true при выключенных провайдерах, ошибке embedQuery, сбое или неполном ответе reranker', async () => {
    const logger = { setContext: vi.fn(), warn: vi.fn() } as unknown as PinoLogger;
    const noopEmbed: EmbeddingProvider = {
      isAvailable: () => false,
      modelName: () => 'none',
      dimensions: () => 1024,
      embedDocuments: vi.fn(),
      embedQuery: vi.fn(),
    };
    const okRerank: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge',
      rerank: vi.fn(async () => [0.8]),
    };

    const disabledSvc = new SearchSemanticService({} as never, noopEmbed, okRerank, logger);
    expect(disabledSvc.isAvailable()).toBe(false);
    expect(await disabledSvc.search(baseSqlParams())).toEqual({ degraded: true });

    const failingEmbed: EmbeddingProvider = {
      ...noopEmbed,
      isAvailable: () => true,
      embedQuery: vi.fn(async () => {
        throw new Error('embed timeout');
      }),
    };
    const repo = {
      search: vi.fn(async () => ({ rows: [baseRow({})], counts: [] })),
      findVectorCandidates: vi.fn(async () => []),
      findSemanticDocsByKeys: vi.fn(async () => []),
    };
    const embedFailSvc = new SearchSemanticService(repo as never, failingEmbed, okRerank, logger);
    expect(await embedFailSvc.search(baseSqlParams())).toEqual({ degraded: true });

    const okEmbed: EmbeddingProvider = {
      ...noopEmbed,
      isAvailable: () => true,
      embedQuery: vi.fn(async () => [1, 0]),
    };
    const failRerank: RerankerProvider = {
      ...okRerank,
      rerank: vi.fn(async () => {
        throw new Error('reranker 503');
      }),
    };
    const rerankFailSvc = new SearchSemanticService(repo as never, okEmbed, failRerank, logger);
    expect(await rerankFailSvc.search(baseSqlParams())).toEqual({ degraded: true });

    // Неполный массив оценок от реранкера → тоже деградация.
    const shortRerank: RerankerProvider = { ...okRerank, rerank: vi.fn(async () => []) };
    const shortSvc = new SearchSemanticService(repo as never, okEmbed, shortRerank, logger);
    expect(await shortSvc.search(baseSqlParams())).toEqual({ degraded: true });
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });

  it('SearchService: mode=instant не вызывает semantic, а сбой mode=semantic мягко откатывает в instant с degradedToInstant', async () => {
    const repo = {
      hasDocuments: vi.fn(async () => true),
      hasSearchTerms: vi.fn(async () => true),
      search: vi.fn(async () => ({
        rows: [baseRow({})],
        counts: [{ source_type: 'task', cnt: 1, fts_cnt: 1 }],
      })),
      sourceRefs: vi.fn(async () => []),
    };
    const analytics = { record: vi.fn() };
    const visibility = {
      build: vi.fn(async () => ({ enabledTypes: ['task'], sql: Prisma.sql`true` })),
    };
    const semantic = {
      isAvailable: vi.fn(() => true),
      search: vi.fn(async () => ({ degraded: true as const })),
    };
    const service = new SearchService(
      repo as never,
      analytics as never,
      visibility as never,
      { refsFor: vi.fn(async () => []) } as never,
      { searchIds: vi.fn(async () => []), refs: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
      { conversationRefs: vi.fn(async () => []) } as never,
      { spaceMeta: vi.fn(async () => new Map()) } as never,
      semantic as never,
    );

    const actor = { id: 'u-1', permissions: [] } as never;
    const instant = await service.search(actor, {
      q: 'фундамент',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    });
    expect(instant.mode).toBe('instant');
    expect(instant.semanticAvailable).toBe(true);
    expect(instant.degradedToInstant).toBeUndefined();
    expect(instant.items[0]?.relevanceScore).toBeUndefined();
    expect(semantic.search).not.toHaveBeenCalled();

    const degraded = await service.search(actor, {
      q: 'фундамент',
      mode: 'semantic',
      sort: 'relevance',
      limit: 20,
    });
    expect(semantic.search).toHaveBeenCalledTimes(1);
    expect(degraded.mode).toBe('instant');
    expect(degraded.semanticAvailable).toBe(true);
    expect(degraded.degradedToInstant).toBe(true);
    expect(degraded.items).toHaveLength(1);
    expect(analytics.record).toHaveBeenLastCalledWith(
      actor,
      expect.anything(),
      expect.objectContaining({ mode: 'instant' }),
    );
  });
});
