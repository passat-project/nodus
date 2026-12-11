import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { searchRequestSchema, searchResponseSchema } from '@nodus/contracts';

import { AppModule } from '../../src/app.module.js';
import { truncateAndNormalizeVector } from '../../src/core/ai-search/vector-math.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../src/core/ports/embedding-provider.port.js';
import {
  RERANKER_PROVIDER,
  type RerankerProvider,
} from '../../src/core/ports/reranker-provider.port.js';
import { SearchChunksRepository } from '../../src/modules/search/chunks/search-chunks.repository.js';
import { SearchSemanticService } from '../../src/modules/search/search-semantic.service.js';
import { SearchService } from '../../src/modules/search/search.service.js';
import {
  cleanupSemanticFixture,
  seedSemanticFixture,
  SEMANTIC_TEST_MODEL,
  semanticUnitVec,
  type SemanticFixtureContext,
} from './search-semantic.integration.helper.js';
import { ensureTestDatabase } from './test-db.js';

/** Строит нормированный 1024-вектор с заданным косинусным сходством `cos` к оси `axis` (#1275). */
function vecWithCos(axis: number, cos: number, orthoAxis: number): number[] {
  const raw = new Array<number>(1024).fill(0);
  raw[axis] = cos;
  raw[orthoAxis] = Math.sqrt(Math.max(0, 1 - cos * cos));
  return truncateAndNormalizeVector(raw, 1024);
}

/**
 * Интеграционный тест гибридного поиска `mode=instant|semantic` на реальном PostgreSQL 18 + pgvector (#1252, #1275):
 * - сущность без вектора в `search_chunks` не пропадает и получает `relevanceScore` от реранкера;
 * - pre-filter прав доступа и ADR-0050 (чужие БЗ/чаты/задачи и конфиденциальные письма исключены из выдачи и фасетов);
 * - Confidence Gate (`< 0.35` без лексического попадания) отсекает шум (`cos=0.40`), а синоним (`cos=0.65`) спасается;
 * - мягкий fallback `degradedToInstant: true` без HTTP 500 + запись `mode` и `took_ms` в `search_queries`.
 */
describe('Двухрежимный гибридный поиск mode=instant|semantic (#1252)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let search: SearchService;
  let ctx: SemanticFixtureContext;

  let failEmbed = false;
  let failRerank = false;
  const rerankSeenPassages: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '2';
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;

    const fakeEmbeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => SEMANTIC_TEST_MODEL,
      dimensions: () => 1024,
      embedDocuments: async (texts) => texts.map(() => semanticUnitVec(0)),
      embedQuery: async (query) => {
        if (failEmbed) throw new Error('embed unavailable');
        if (query.includes('абракадабра')) return vecWithCos(2, 0.4, 3);
        if (query.includes('синоним')) return vecWithCos(0, 0.65, 4);
        return semanticUnitVec(0);
      },
    };
    const fakeReranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker-v2-m3-Q8_0',
      rerank: async (query, passages) => {
        if (failRerank) throw new Error('reranker timeout');
        rerankSeenPassages.length = 0;
        rerankSeenPassages.push(...passages);
        if (query.includes('абракадабра')) return passages.map(() => 0.12);
        if (query.includes('синоним')) return passages.map(() => 0.004);
        return passages.map((text) => {
          if (text.includes('эвакуационного выхода')) return 0.94;
          if (ctx && text.includes(`маркер${ctx.run}`)) return 0.83;
          return 0.12;
        });
      },
    };

    module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(fakeEmbeddings)
      .overrideProvider(RERANKER_PROVIDER)
      .useValue(fakeReranker)
      .compile();
    await module.init();

    prisma = module.get(PrismaService);
    search = module.get(SearchService);
    const chunksRepo = module.get(SearchChunksRepository);
    const flags = module.get(FeatureFlagService);
    for (const flag of ['tasks', 'projects', 'correspondence', 'chat', 'crm', 'kb']) {
      await flags.setEnabled(flag, true);
    }
    ctx = await seedSemanticFixture(prisma, chunksRepo);
  }, 60_000);

  afterAll(async () => {
    if (prisma && ctx) await cleanupSemanticFixture(prisma, ctx);
    if (module) await module.close();
  });

  it('mode=semantic: сущность без вектора не пропадает, чужие/конфиденциальные исключены из выдачи и фасетов (ADR-0050/ADR-0052)', async () => {
    const res = await search.search(
      ctx.alice,
      searchRequestSchema.parse({ q: `маркер${ctx.run}`, mode: 'semantic' }),
    );
    expect(searchResponseSchema.safeParse(res).success).toBe(true);
    expect(res.mode).toBe('semantic');
    expect(res.semanticAvailable).toBe(true);
    expect(res.degradedToInstant).toBeUndefined();

    const ids = res.items.map((i) => i.id);
    expect(ids).toEqual([ctx.kbFirePage, ctx.taskNoVector]);
    expect(res.items[0]?.relevanceScore).toBe(0.94);
    expect(res.items[0]?.matchSource).toBe('kb_section');
    expect(res.items[0]?.matchMeta).toEqual({
      headingSlug: 'evakuatsiya',
      headingTitle: 'Эвакуация',
    });
    expect(res.items[1]?.relevanceScore).toBe(0.83);
    expect(rerankSeenPassages.some((p) => p.includes(`маркер${ctx.run}`))).toBe(true);

    // Жёсткий security pre-filter + ADR-0050: ни одной чужой, архивной, секретной или конфиденциальной записи!
    expect(ids).not.toContain(ctx.taskForeign);
    expect(ids).not.toContain(ctx.projectSecret);
    expect(ids).not.toContain(ctx.kbForeignPage);
    expect(ids).not.toContain(ctx.kbArchivedPage);
    expect(ids).not.toContain(ctx.letterConfidential);
    expect(ids).not.toContain(ctx.msgForeign);
    expect(res.facets.types.letter ?? 0).toBe(0);
    expect(res.facets.types.message ?? 0).toBe(0);
    expect(res.facets.types.project ?? 0).toBe(0);
    expect(res.facets.types.task).toBe(1);
    expect(res.facets.types.kb_page).toBe(1);

    // Чужой spaceId не раскрывает закрытую БЗ.
    const foreignRes = await search.search(
      ctx.alice,
      searchRequestSchema.parse({
        q: `маркер${ctx.run}`,
        mode: 'semantic',
        spaceIds: [ctx.spaceForeign],
      }),
    );
    expect(foreignRes.items).toEqual([]);
  });

  it('Confidence Gate отсекает < 0.35 без лексики, а сбой embed/rerank мягко деградирует в instant без 500 + пишет search_queries.mode', async () => {
    const noiseRes = await search.search(
      ctx.alice,
      searchRequestSchema.parse({ q: `абракадабра${ctx.run}`, mode: 'semantic' }),
    );
    expect(noiseRes.mode).toBe('semantic');
    expect(noiseRes.items).toEqual([]);
    expect(noiseRes.total).toBe(0);

    // Гибридная калибровка (#1275): сильный синоним Qwen3-4B (`cos=0.65`) спасается при консервативном скоре реранкера (`0.004`).
    const synonymRes = await search.search(
      ctx.alice,
      searchRequestSchema.parse({ q: `синоним${ctx.run}`, mode: 'semantic' }),
    );
    expect(synonymRes.mode).toBe('semantic');
    expect(synonymRes.items.map((i) => i.id)).toEqual([ctx.kbFirePage]);
    expect(synonymRes.items[0]?.relevanceScore).toBeGreaterThanOrEqual(0.35);
    expect(synonymRes.items[0]?.relevanceScore).toBeLessThan(0.8);

    // Сбрасываем кэш эмбеддингов перед проверкой сбоя провайдера, чтобы `embedQuery` вызвался реально (#1431).
    module.get(SearchSemanticService).clearCache();
    failEmbed = true;
    const degradedEmbed = await search.search(
      ctx.alice,
      searchRequestSchema.parse({ q: `маркер${ctx.run}`, mode: 'semantic' }),
    );
    failEmbed = false;
    expect(degradedEmbed.mode).toBe('instant');
    expect(degradedEmbed.degradedToInstant).toBe(true);
    expect(degradedEmbed.items.some((i) => i.id === ctx.taskNoVector)).toBe(true);

    failRerank = true;
    const degradedRerank = await search.search(
      ctx.alice,
      searchRequestSchema.parse({ q: `маркер${ctx.run}`, mode: 'semantic' }),
    );
    failRerank = false;
    expect(degradedRerank.mode).toBe('instant');
    expect(degradedRerank.degradedToInstant).toBe(true);

    const t0 = performance.now();
    const instantRes = await search.search(
      ctx.alice,
      searchRequestSchema.parse({ q: `маркер${ctx.run}`, mode: 'instant' }),
    );
    expect(performance.now() - t0).toBeLessThan(500);
    expect(instantRes.mode).toBe('instant');
    expect(instantRes.items.every((i) => i.relevanceScore === undefined)).toBe(true);

    await vi.waitFor(
      async () => {
        const logged = await prisma.searchQuery.findMany({
          where: { actorId: ctx.alice.id },
          select: { mode: true, tookMs: true },
        });
        const modes = new Set(logged.map((r) => r.mode));
        expect(modes.has('semantic')).toBe(true);
        expect(modes.has('instant')).toBe(true);
      },
      { timeout: 5_000, interval: 50 },
    );
  });
});
