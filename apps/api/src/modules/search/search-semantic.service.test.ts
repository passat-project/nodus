import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';

import { Prisma } from '../../generated/prisma/client.js';
import type {
  AiSearchPriorityGatePort,
  AiSearchTimeouts,
} from '../../core/ports/ai-search-priority-gate.port.js';
import type { EmbeddingProvider } from '../../core/ports/embedding-provider.port.js';
import type { RerankerProvider } from '../../core/ports/reranker-provider.port.js';
import type { SearchSqlParams } from './search-query.sql.js';
import type { SearchResultRow } from './search.repository.js';
import { SearchSemanticService } from './search-semantic.service.js';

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
          source_type: 'task' as const,
          source_id: TASK_ID,
          title: 'Расчёт свайного фундамента',
          body: 'Подготовить расчёт',
          payload: { number: 12 },
          source_created_at: NOW,
          author_id: null,
          participant_ids: [],
          recent_hit: false,
        },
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

    // Курсорная пагинация по `relevance` отсекает уже выданный верхний результат.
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

    // Пагинация с `sort: 'newest'` при равных `source_created_at`: ни одна строка не теряется (I7).
    const newestPage1 = await service.search(baseSqlParams({ sort: 'newest', limit: 1 }));
    expect(newestPage1.degraded).toBe(false);
    if (!newestPage1.degraded) {
      expect(newestPage1.rows[0]?.source_id).toBe(KB_ID);
      const newestPage2 = await service.search(
        baseSqlParams({
          sort: 'newest',
          limit: 1,
          cursor: { kind: 'newest', createdAtIso: NOW.toISOString(), type: 'kb_page', id: KB_ID },
        }),
      );
      expect(newestPage2.degraded).toBe(false);
      if (!newestPage2.degraded) {
        expect(newestPage2.rows.map((r) => r.source_id)).toEqual([TASK_ID]);
      }
    }
    // В embedQuery и rerank передаются интерактивные AbortSignal и приоритет GPU (#1262, #1386).
    expect(embeddings.embedQuery).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(AbortSignal),
      {
        priority: 'user',
      },
    );
    expect(reranker.rerank).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.any(AbortSignal),
    );
  });

  it('оборачивает весь пайплайн в priorityGate.runInteractive и уважает настраиваемые таймауты (#1262)', async () => {
    const order: string[] = [];
    const repo = {
      search: vi.fn(async () => ({
        rows: [baseRow({ source_type: 'task', source_id: TASK_ID })],
        counts: [{ source_type: 'task', cnt: 1, fts_cnt: 1 }],
      })),
      findVectorCandidates: vi.fn(async () => []),
      findSemanticDocsByKeys: vi.fn(async () => []),
    };
    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B-Q4_K_M',
      dimensions: () => 1024,
      embedDocuments: vi.fn(),
      embedQuery: vi.fn(async () => {
        order.push('embedQuery');
        return [1, 0];
      }),
    };
    const reranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker-v2-m3-Q8_0',
      rerank: vi.fn(async () => {
        order.push('rerank');
        return [0.91];
      }),
    };
    const priorityGate: AiSearchPriorityGatePort = {
      isInteractiveBusy: () => false,
      waitForBackgroundTurn: vi.fn(async () => undefined),
      runInteractive: vi.fn(async (work) => {
        order.push('gate:enter');
        try {
          return await work();
        } finally {
          order.push('gate:exit');
        }
      }),
    };
    const timeouts: AiSearchTimeouts = {
      embedQueryTimeoutMs: 4_500,
      rerankTimeoutMs: 5_500,
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() } as unknown as PinoLogger;

    const service = new SearchSemanticService(
      repo as never,
      embeddings,
      reranker,
      logger,
      undefined,
      priorityGate,
      timeouts,
    );

    const out = await service.search(baseSqlParams());
    expect(out.degraded).toBe(false);
    expect(priorityGate.runInteractive).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['gate:enter', 'embedQuery', 'rerank', 'gate:exit']);

    // Проверяем, что настраиваемый короткий таймаут embedQuery реально прерывает зависший эмбеддер.
    const slowEmbed: EmbeddingProvider = {
      ...embeddings,
      embedQuery: vi.fn(
        (_q, signal) =>
          new Promise<number[]>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')));
          }),
      ),
    };
    const tightService = new SearchSemanticService(
      repo as never,
      slowEmbed,
      reranker,
      logger,
      undefined,
      priorityGate,
      { embedQueryTimeoutMs: 30, rerankTimeoutMs: 500 },
    );
    const degraded = await tightService.search(baseSqlParams());
    expect(degraded).toEqual({ degraded: true });
  });
});
