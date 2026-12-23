import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { SearchSqlParams } from './search-query.sql.js';
import { buildVectorCandidatesSql } from './search-semantic.sql.js';
import { SearchRepository } from './search.repository.js';

const params = (): SearchSqlParams => ({
  q: 'смета',
  likePrefix: 'смета%',
  digits: null,
  actorId: '11111111-1111-4111-8111-111111111111',
  enabledTypes: ['task'],
  types: ['task'],
  visibility: Prisma.empty,
  counterpartyIds: [],
  sort: 'relevance',
  cursor: null,
  limit: 20,
});

const repositoryWith = () => {
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(undefined),
    $queryRaw: vi.fn(),
  };
  const prisma = {
    $transaction: (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  };
  return { repo: new SearchRepository(prisma as never), tx };
};

/**
 * Счётчики выдачи (#952, Р14): считаются по полному предикату совпадения, а
 * не по окнам поисковых ног; триграммы — второй фазой только когда FTS дал
 * < 5 строк (как в самой выдаче). Таймаут — явный SEARCH_TIMEOUT.
 */
describe('репозиторий поиска: счётчики и таймаут (#952)', () => {
  it('мало FTS-совпадений — счётчики пересчитываются с триграммами', async () => {
    const { repo, tx } = repositoryWith();
    tx.$queryRaw
      .mockResolvedValueOnce([{ source_type: 'task', cnt: 1, fts_cnt: 1 }])
      .mockResolvedValueOnce([{ source_type: 'task', cnt: 3, fts_cnt: 1 }])
      .mockResolvedValueOnce([]);

    const result = await repo.search(params());

    expect(result.counts).toEqual([{ source_type: 'task', cnt: 3, fts_cnt: 1 }]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('FTS дал ≥ 5 строк — триграммы не считаются', async () => {
    const { repo, tx } = repositoryWith();
    tx.$queryRaw
      .mockResolvedValueOnce([{ source_type: 'task', cnt: 5, fts_cnt: 5 }])
      .mockResolvedValueOnce([]);

    await repo.search(params());

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('statement timeout → SEARCH_TIMEOUT, а не пустая выдача', async () => {
    const { repo, tx } = repositoryWith();
    tx.$queryRaw.mockRejectedValueOnce(new Error('canceling statement due to statement timeout'));

    await expect(repo.search(params())).rejects.toBeInstanceOf(DomainException);
  });

  it('при 0 FTS-совпадений по вложениям и слове ≥ 5 букв запускает мягкий pg_trgm fallback с порогом 0.55 (#1250)', async () => {
    const { repo, tx } = repositoryWith();
    const msgId = '22222222-2222-4222-8222-222222222222';
    tx.$queryRaw
      // Фаза 1: FTS по вложениям = 0
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      // Мягкий pg_trgm fallback по file_text_pages
      .mockResolvedValueOnce([
        {
          source_type: 'message',
          source_id: msgId,
          sim: 0.72,
          page: 1,
          file_kind: 'image',
          page_text: 'Схема реконструции кровли корпуса 2',
        },
      ])
      // Фаза 2: пересчёт счётчиков с найденным триграммным кандидатом
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 1, fts_cnt: 0, att_fts_cnt: 0 }])
      // Страница выдачи
      .mockResolvedValueOnce([
        {
          source_type: 'message',
          source_id: msgId,
          title: '',
          body: 'screen.png',
          payload: {},
          source_created_at: new Date(),
          author_id: null,
          participant_ids: [],
          score_int: 35000,
          exact_leg: false,
          fts_leg: false,
          trgm_leg: true,
          cp_leg: false,
          title_hit: false,
          body_hit: false,
          number_hit: false,
          recent_hit: false,
          body_headline: '',
        },
      ]);

    const result = await repo.search({
      ...params(),
      q: 'реконструкция',
      enabledTypes: ['message'],
      types: ['message'],
    });

    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith(
      'SET LOCAL pg_trgm.word_similarity_threshold = 0.55',
    );
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith('SET LOCAL random_page_cost = 1.1');
    expect(result.rows[0]?.body_headline).toContain('[скриншот]');
    expect(result.rows[0]?.body_hit).toBe(true);
  });

  it('findVectorCandidates выставляет set_config и маппит чанки, findSemanticDocsByKeys догружает документы (#1252)', async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => [
        {
          source_type: 'kb_page',
          source_id: '33333333-3333-4333-8333-333333333333',
          file_id: null,
          page: null,
          heading_slug: 'glava',
          heading_path: 'Раздел → Глава',
          context_prefix: '[БЗ]',
          content: 'Текст главы',
          similarity: 0.91,
          file_kind: null,
        },
      ]),
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };
    const repo = new SearchRepository(prisma as never);
    const hits = await repo.findVectorCandidates(params(), {
      queryVector: [0.6, 0.8],
      embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
      docLimit: 40,
    });
    // Один объединённый параметризованный вызов `SELECT set_config(...)` (экономия 3 RTT и защита от P2028, #1269).
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.headingSlug).toBe('glava');

    expect(await repo.findSemanticDocsByKeys(params(), [])).toEqual([]);
    tx.$queryRaw.mockResolvedValueOnce([
      {
        source_type: 'kb_page',
        source_id: '33333333-3333-4333-8333-333333333333',
        title: 'Регламент',
        body: 'Тело',
        payload: {},
        source_created_at: new Date(),
        author_id: null,
        participant_ids: [],
        recent_hit: false,
      } as never,
    ]);
    const docs = await repo.findSemanticDocsByKeys(params(), [
      { sourceType: 'kb_page', sourceId: '33333333-3333-4333-8333-333333333333' },
    ]);
    // 1 объединённый set_config в findVectorCandidates + 1 set_config statement_timeout в findSemanticDocsByKeys (#1269).
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(docs).toHaveLength(1);
  });

  it('порог < 5 FTS считается строго по выбранным types (нет total:0 при опечатке в project, #1264)', async () => {
    const { repo, tx } = repositoryWith();
    tx.$queryRaw
      // В message 12 FTS-совпадений, но в выбранном project — 0 → фаза 2 с триграммами обязана запуститься!
      .mockResolvedValueOnce([
        { source_type: 'message', cnt: 12, fts_cnt: 12, att_fts_cnt: 0 },
        { source_type: 'project', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 },
      ])
      .mockResolvedValueOnce([
        { source_type: 'message', cnt: 12, fts_cnt: 12, att_fts_cnt: 0 },
        { source_type: 'project', cnt: 1, fts_cnt: 0, att_fts_cnt: 0 },
      ])
      .mockResolvedValueOnce([]);

    const result = await repo.search({
      ...params(),
      enabledTypes: ['message', 'project'],
      types: ['project'],
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(result.counts.find((c) => c.source_type === 'project')?.cnt).toBe(1);
  });

  it('buildVectorCandidatesSql использует литерал kb_page для partial HNSW, LEFT JOIN file_objects и distance + 0 (#1264)', () => {
    const kbSql = buildVectorCandidatesSql(
      { ...params(), enabledTypes: ['kb_page'], types: ['kb_page'] },
      { vectorLiteral: '[0.6,0.8]', embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M', docLimit: 20 },
    );
    expect(kbSql.sql).toContain("sc.source_type = 'kb_page'");
    expect(kbSql.sql).toContain('LEFT JOIN file_objects fo');
    expect(kbSql.sql).toContain("fo.scan_status <> 'infected'");
    expect(kbSql.sql).toContain('ORDER BY b.distance + 0 ASC');
  });

  it('деградация SAVEPOINT: таймаут attachmentTrgmCandidatesSql не роняет основной поиск в 504 (#1774)', async () => {
    const { repo, tx } = repositoryWith();
    tx.$queryRaw
      // Фаза 1: FTS дал 1 совпадение (att_fts = 0)
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 1, fts_cnt: 1, att_fts_cnt: 0 }])
      // Мягкий pg_trgm fallback падает по своему короткому statement_timeout (57014)
      .mockRejectedValueOnce(
        Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
      )
      // Фаза 2: пересчёт счётчиков с title-триграммами продолжается штатно
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 1, fts_cnt: 1, att_fts_cnt: 0 }])
      // Страница выдачи
      .mockResolvedValueOnce([]);

    const result = await repo.search({
      ...params(),
      q: 'подарок',
      enabledTypes: ['message'],
      types: ['message'],
    });

    expect(result.counts).toEqual([{ source_type: 'message', cnt: 1, fts_cnt: 1, att_fts_cnt: 0 }]);
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith('SAVEPOINT att_trgm_sp');
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith("SET LOCAL statement_timeout = '700ms'");
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT att_trgm_sp');
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith('RELEASE SAVEPOINT att_trgm_sp');
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith("SET LOCAL statement_timeout = '3000ms'");
  });

  it('глобальный запрос из 3–4 слов не запускает тяжёлый attachmentTrgm fallback, а узкий скоуп беседы допускает до 4 слов (#1774)', async () => {
    const { repo: globalRepo, tx: globalTx } = repositoryWith();
    globalTx.$queryRaw
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      // Без attachmentTrgm: сразу фаза 2 счётчиков + страница
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      .mockResolvedValueOnce([]);

    await globalRepo.search({
      ...params(),
      q: 'спасибо огромное за подарок',
      enabledTypes: ['message'],
      types: ['message'],
    });
    expect(globalTx.$executeRawUnsafe).not.toHaveBeenCalledWith('SAVEPOINT att_trgm_sp');
    expect(globalTx.$queryRaw).toHaveBeenCalledTimes(3);

    // В узком скоупе conversationId с 1 вложением: 1) сбор file_ids, 2) counts1, 3) trgm, 4) counts2, 5) page.
    const { repo: scopedRepo, tx: scopedTx } = repositoryWith();
    scopedTx.$queryRaw
      .mockResolvedValueOnce([{ file_id: '44444444-4444-4444-8444-444444444444' }])
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      .mockResolvedValueOnce([]);

    await scopedRepo.search({
      ...params(),
      q: 'спасибо огромное за подарок',
      conversationId: '55555555-5555-4555-8555-555555555555',
      enabledTypes: ['message'],
      types: ['message'],
    });
    expect(scopedTx.$executeRawUnsafe).toHaveBeenCalledWith('SAVEPOINT att_trgm_sp');
    expect(scopedTx.$queryRaw).toHaveBeenCalledTimes(5);
  });

  it('узкий скоуп без вложений полностью пропускает attachmentTrgm fallback (#1774)', async () => {
    const { repo, tx } = repositoryWith();
    tx.$queryRaw
      // scopedAttachmentFileIdsSql вернул 0 вложений
      .mockResolvedValueOnce([])
      // counts1, counts2, page (без attachmentTrgm)
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      .mockResolvedValueOnce([]);

    await repo.search({
      ...params(),
      q: 'a.ivanov',
      conversationId: '55555555-5555-4555-8555-555555555555',
      enabledTypes: ['message'],
      types: ['message'],
    });
    expect(tx.$executeRawUnsafe).not.toHaveBeenCalledWith('SAVEPOINT att_trgm_sp');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it('при переполнении порога > 5000 вложений в скоупе применяется глобальный лимит ≤ 2 слов для OCR-триграмм (#1774)', async () => {
    const { repo, tx } = repositoryWith();
    const overflowRows = Array.from({ length: 5_001 }, (_, i) => ({
      file_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    }));
    tx.$queryRaw
      .mockResolvedValueOnce(overflowRows)
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      .mockResolvedValueOnce([{ source_type: 'message', cnt: 0, fts_cnt: 0, att_fts_cnt: 0 }])
      .mockResolvedValueOnce([]);

    await repo.search({
      ...params(),
      q: 'спасибо огромное за подарок',
      conversationId: '55555555-5555-4555-8555-555555555555',
      enabledTypes: ['message'],
      types: ['message'],
    });
    expect(tx.$executeRawUnsafe).not.toHaveBeenCalledWith('SAVEPOINT att_trgm_sp');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it('hasSearchTerms проверяет numnode поверх buildTsqExpr, включая составные токены с @ и точкой (#1801)', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ n: 1 }])
      .mockResolvedValueOnce([{ n: 0 }]);
    const repo = new SearchRepository({ $queryRaw: queryRaw } as never);

    expect(await repo.hasSearchTerms('a@in')).toBe(true);
    expect(await repo.hasSearchTerms('и в')).toBe(false);

    const firstSql = queryRaw.mock.calls[0]?.[0] as { sql: string; values: unknown[] };
    expect(firstSql.sql).toContain('CAST(');
    expect(firstSql.values).toContain("'a@in':*");
  });
});
