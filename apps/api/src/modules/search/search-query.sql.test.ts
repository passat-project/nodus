import { describe, expect, it } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../../core/database/like-pattern.js';
import {
  buildCountsSql,
  buildPageSql,
  exactCondition,
  type SearchSqlParams,
} from './search-query.sql.js';
import { buildTsqExpr } from './search-query-tsq.sql.js';

const params = (): SearchSqlParams => ({
  q: 'смета',
  likePrefix: 'смета%',
  digits: null,
  actorId: '11111111-1111-4111-8111-111111111111',
  enabledTypes: ['task', 'message'],
  types: ['task', 'message'],
  visibility: Prisma.empty,
  counterpartyIds: [],
  sort: 'relevance',
  cursor: null,
  limit: 20,
});

/**
 * Регресс security-аудита #952: в шаблонной строке TS `ESCAPE '\'` был
 * JS-escape и в SQL уходило `ESCAPE ''` — тогда `\%`/`\_` из
 * likePrefixPattern не экранировали wildcard (поиск «100%» / «лист_1»
 * промахивался точной ногой).
 */
describe('точная нога поиска (#952)', () => {
  it('передаёт в SQL ESCAPE-символ и экранированный префикс', () => {
    const sql = exactCondition({
      q: '100%',
      likePrefix: `${escapeLikePattern('100%')}%`,
      digits: null,
    });
    expect(sql.sql).toContain(`ESCAPE '\\'`);
    expect(sql.values).toContain('100\\%%');
  });

  it('подчёркивание тоже литерал', () => {
    const sql = exactCondition({
      q: 'лист_1',
      likePrefix: `${escapeLikePattern('лист_1')}%`,
      digits: null,
    });
    expect(sql.values).toContain('лист\\_1%');
  });

  // Регресс #1695: без явного IS NOT NULL планировщик не всегда доказывает
  // совместимость с частичными индексами `search_documents_*_lower_prefix_idx`
  // и уходит в Parallel Seq Scan по миллиону строк `search_documents`.
  it('ограничивает префиксный LIKE по regNumber и code условием IS NOT NULL (#1695)', () => {
    const sql = exactCondition({
      q: 'ПР-12',
      likePrefix: `${escapeLikePattern('ПР-12')}%`,
      digits: '12',
    }).sql;
    expect(sql).toContain(
      `doc.payload->>'regNumber' IS NOT NULL AND lower(doc.payload->>'regNumber') LIKE lower(`,
    );
    expect(sql).toContain(
      `doc.payload->>'code' IS NOT NULL AND lower(doc.payload->>'code') LIKE lower(`,
    );
  });
});

describe('фильтр беседы (#956)', () => {
  const conversationId = '8f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e11';

  it('без conversationId SQL не сужает выдачу', () => {
    expect(buildPageSql(params()).sql).not.toContain('doc.conversation_id');
  });

  it('с conversationId — pre-filter во всех ногах и счётчиках', () => {
    const sql = buildPageSql({ ...params(), conversationId });
    // baseFilter инлайнится в каждую ногу CTE (exact/fts/trgm).
    expect(sql.sql.match(/doc\.conversation_id/g)?.length).toBeGreaterThanOrEqual(3);
    expect(sql.values).toContain(conversationId);
  });

  it('excludeConfidential — жёсткий pre-filter во всех ногах (#1277)', () => {
    const count = (sql: string): number => (sql.match(/doc\.confidential = false/g) ?? []).length;
    const without = count(buildPageSql(params()).sql);
    const withFlag = count(buildPageSql({ ...params(), excludeConfidential: true }).sql);
    expect(withFlag - without).toBeGreaterThanOrEqual(3);
  });

  it('очистка C0 перед ts_headline не использует запрещённый в PostgreSQL UTF-8 escape \\x00 (#1246)', () => {
    const sql = buildPageSql(params()).sql;
    expect(sql).not.toContain('\\x00');
    expect(sql).toContain("E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'");
  });

  it('масштабирует score_int на 35000, использует ts_rank_cd(..., 5), фразовый и exact бусты (#1264, #1833)', () => {
    const sql = buildPageSql({
      ...params(),
      q: 'подтверждающие материалы',
      likePrefix: 'подтверждающие материалы%',
      types: ['letter', 'message'],
      counterpartyIds: ['22222222-2222-4222-8222-222222222222'],
    }).sql;
    expect(sql).toContain('35000.0');
    expect(sql).toContain('ts_rank_cd(search_tsv(doc.title, doc.body, doc.keywords), tsq.q, 5)');
    expect(sql).toContain('phraseto_tsquery');
    expect(sql).toContain('exact_tsq');
    expect(sql).toContain('strict_exact_leg');
    expect(sql).toContain('lower(doc.title) LIKE lower(');
    expect(sql).toContain('GREATEST(0, EXTRACT(EPOCH');
    expect(sql).toContain('0.35 + 0.65 * exp');
    expect(sql).toContain("doc.source_type = 'message' AND doc.author_id =");
    // Направление `<%` обязано быть `query <% doc.title`, чтобы работал GIN-индекс `search_documents_title_trgm`.
    expect(sql).toContain('<% doc.title');
    expect(sql).not.toContain('doc.title <%');
  });

  it('для file с excludeConfidential применяет defense-in-depth фильтр по неконфиденциальному родителю (#1833)', () => {
    const sql = buildPageSql({
      ...params(),
      types: ['file'],
      enabledTypes: ['file', 'message'],
      excludeConfidential: true,
      parentVisibility: Prisma.sql`parent.acl_kind = 'conversation'`,
      secretProjectIds: ['22222222-2222-4222-8222-222222222222'],
    }).sql;
    expect(sql).toContain('search_document_files sdf_nc');
    expect(sql).toContain('parent.confidential = false');
    expect(sql).toContain('parent.ai_excluded = false');
  });

  it('disableTitleTrigram отключает pg_trgm ногу для длинных естественных вопросов (> 4 слов, #1269)', () => {
    const sql = buildPageSql({ ...params(), disableTitleTrigram: true }).sql;
    expect(sql).not.toContain('<% doc.title');
    expect(sql).not.toContain('word_similarity(');
  });
});

describe('курсор newest с микросекундами (#1328)', () => {
  it('страница отдаёт точный ISO-момент из БД для курсора', () => {
    const sql = buildPageSql(params()).sql;
    expect(sql).toContain("to_char(s.source_created_at AT TIME ZONE 'UTC'");
    expect(sql).toContain('source_created_at_iso');
  });

  it('курсор newest сравнивается кастом ::timestamptz с точным значением', () => {
    const id = '3f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e12';
    const built = buildPageSql({
      ...params(),
      sort: 'newest',
      cursor: { kind: 'newest', createdAtIso: '2026-12-08T10:00:00.123456Z', type: 'message', id },
    });
    expect(built.sql).toContain('::timestamptz');
    expect(built.values).toContain('2026-12-08T10:00:00.123456Z');
    // В `sort='newest'` сначала берётся LIMIT 300 по дате, и только затем считается `ts_rank_cd` (#1695).
    expect(built.sql).toContain('ORDER BY doc.source_created_at DESC, doc.source_id ASC');
    expect(built.sql).toContain('LIMIT 300');
  });
});

describe('ускорение счётчиков и широких FTS-запросов (#1695, #1964)', () => {
  it('buildCountsSql разделяет doc_fts_matches и doc_exact_matches через UNION ALL без OR по search_tsv', () => {
    const sql = buildCountsSql(params(), false).sql;
    expect(sql).toContain('doc_fts_matches AS');
    expect(sql).toContain('doc_exact_matches AS');
    expect(sql).toContain('UNION ALL SELECT * FROM doc_exact_matches');
    expect(sql).not.toContain('OR search_tsv(');
  });

  it('capFtsCandidates ограничивает FTS-кандидатов до LIMIT 3000 перед ts_rank_cd', () => {
    const uncapped = buildPageSql(params()).sql;
    const capped = buildPageSql({ ...params(), capFtsCandidates: true }).sql;
    expect(uncapped).not.toContain('LIMIT 3000');
    expect(capped).toContain('LIMIT 3000');
    expect(uncapped).toContain('OFFSET 0');
    expect(capped).toContain('OFFSET 0');
  });

  it('buildTsqExpr сохраняет префиксный поиск для стоп-префиксов длиной ≥ 3 (раз → разработка)', () => {
    const tsq = buildTsqExpr('раз');
    expect(tsq.sql).toContain("COALESCE(NULLIF(to_tsquery('russian',");
    expect(tsq.sql).toContain("to_tsquery('simple',");
    expect(tsq.values).toContain('раз:*');
  });
});
