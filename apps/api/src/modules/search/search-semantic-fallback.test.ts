import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';
import { searchResponseSchema } from '@nodus/contracts';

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

/** Собирает минимальную строку результата `SearchResultRow` для тестов деградации. */
function makeRow(overrides: Partial<SearchResultRow> = {}): SearchResultRow {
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

/** Собирает параметры SQL-запроса поиска для тестов отказоустойчивости. */
function makeParams(overrides: Partial<SearchSqlParams> = {}): SearchSqlParams {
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

describe('SearchSemanticService: деградация, таймауты, AbortSignal и concurrency cap (#1252)', () => {
  it('возвращает degraded: true при сбоях провайдеров, гидратации, AbortSignal и превышении лимита параллелизма', async () => {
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
    expect(await disabledSvc.search(makeParams())).toEqual({ degraded: true });

    const failingEmbed: EmbeddingProvider = {
      ...noopEmbed,
      isAvailable: () => true,
      embedQuery: vi.fn(async () => {
        throw new Error('embed timeout');
      }),
    };
    const repo = {
      search: vi.fn(async () => ({ rows: [makeRow()], counts: [] })),
      findVectorCandidates: vi.fn(async () => []),
      findSemanticDocsByKeys: vi.fn(async () => []),
    };
    const embedFailSvc = new SearchSemanticService(repo as never, failingEmbed, okRerank, logger);
    expect(await embedFailSvc.search(makeParams())).toEqual({ degraded: true });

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
    expect(await rerankFailSvc.search(makeParams())).toEqual({ degraded: true });

    // Неполный массив оценок от реранкера → тоже деградация.
    const shortRerank: RerankerProvider = { ...okRerank, rerank: vi.fn(async () => []) };
    const shortSvc = new SearchSemanticService(repo as never, okEmbed, shortRerank, logger);
    expect(await shortSvc.search(makeParams())).toEqual({ degraded: true });

    // Сбой на стадии гидратации (`findSemanticDocsByKeys`) → мягкая деградация без 500.
    const hydrateFailRepo = {
      search: vi.fn(async () => ({ rows: [], counts: [] })),
      findVectorCandidates: vi.fn(async () => [
        {
          sourceType: 'kb_page' as const,
          sourceId: KB_ID,
          fileId: null,
          page: null,
          headingSlug: null,
          headingPath: null,
          contextPrefix: '[БЗ]',
          content: 'Текст',
          similarity: 0.9,
          fileKind: null,
        },
      ]),
      findSemanticDocsByKeys: vi.fn(async () => {
        throw new Error('hydrate timeout');
      }),
    };
    const hydrateSvc = new SearchSemanticService(
      hydrateFailRepo as never,
      okEmbed,
      okRerank,
      logger,
    );
    expect(await hydrateSvc.search(makeParams())).toEqual({ degraded: true });

    // Уже отменённый AbortSignal клиента → немедленная деградация без запуска GPU.
    const aborted = new AbortController();
    aborted.abort();
    expect(await shortSvc.search(makeParams(), aborted.signal)).toEqual({ degraded: true });

    // Ограничение параллелизма на пользователя (concurrency cap = 2): 3-й одновременный → degraded.
    const resolvers: Array<() => void> = [];
    const slowEmbed: EmbeddingProvider = {
      ...okEmbed,
      embedQuery: vi.fn(
        () =>
          new Promise<number[]>((resolve) => {
            resolvers.push(() => resolve([1, 0]));
          }),
      ),
    };
    const capSvc = new SearchSemanticService(repo as never, slowEmbed, okRerank, logger);
    const p1 = capSvc.search(makeParams());
    const p2 = capSvc.search(makeParams());
    expect(await capSvc.search(makeParams())).toEqual({ degraded: true });
    for (const release of resolvers) release();
    await Promise.allSettled([p1, p2]);
    expect(logger.warn).toHaveBeenCalledTimes(5);

    // Изоляция отказа лексической ноги (например, SEARCH_TIMEOUT на длинном вопросе): векторная нога всё равно возвращает результат (#1269).
    const lexTimeoutRepo = {
      search: vi.fn(async () => {
        throw new Error('SEARCH_TIMEOUT');
      }),
      findVectorCandidates: vi.fn(async () => [
        {
          sourceType: 'kb_page' as const,
          sourceId: KB_ID,
          fileId: null,
          page: null,
          headingSlug: null,
          headingPath: null,
          contextPrefix: '[БЗ]',
          content: 'Свайный фундамент корпуса Б',
          similarity: 0.91,
          fileKind: null,
        },
      ]),
      findSemanticDocsByKeys: vi.fn(async () => [
        {
          source_type: 'kb_page',
          source_id: KB_ID,
          title: 'Регламент фундаментов',
          body: 'Свайный фундамент корпуса Б',
          payload: { spaceId: 's-1', spaceKind: 'corp', pathLabel: 'Стандарты' },
          source_created_at: NOW,
          author_id: null,
          participant_ids: [],
          recent_hit: false,
        },
      ]),
    };
    const lexIsoSvc = new SearchSemanticService(lexTimeoutRepo as never, okEmbed, okRerank, logger);
    const lexIsoRes = await lexIsoSvc.search(makeParams());
    expect(lexIsoRes.degraded).toBe(false);
    if (!lexIsoRes.degraded) {
      expect(lexIsoRes.rows).toHaveLength(1);
      expect(lexIsoRes.rows[0]?.source_id).toBe(KB_ID);
    }
  });

  it('SearchService: mode=instant не вызывает semantic, а сбой mode=semantic мягко откатывает в instant', async () => {
    const repo = {
      hasDocuments: vi.fn(async () => true),
      hasSearchTerms: vi.fn(async () => true),
      search: vi.fn(async () => ({
        rows: [makeRow()],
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

    // Обрыв HTTP-соединения клиентом: ни fallback на repo.search, ни запись в аналитику не выполняются.
    repo.search.mockClear();
    analytics.record.mockClear();
    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await service.search(
      actor,
      { q: 'фундамент', mode: 'semantic', sort: 'relevance', limit: 20 },
      aborted.signal,
    );
    expect(cancelled.items).toEqual([]);
    expect(cancelled.degradedToInstant).toBeUndefined();
    expect(cancelled.tookMs).toBeGreaterThanOrEqual(0);
    expect(searchResponseSchema.safeParse(cancelled).success).toBe(true);
    expect(repo.search).not.toHaveBeenCalled();
    expect(analytics.record).not.toHaveBeenCalled();
  });
});
