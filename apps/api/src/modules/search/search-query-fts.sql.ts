import { Prisma } from '../../generated/prisma/client.js';
import { recencyMultiplierSql, type SearchSqlParams } from './search-query-filters.sql.js';

/**
 * Собирает SQL-тело `fts_leg` с защитой от CPU-вырождения `ts_rank_cd` на широких запросах (#1695, #1964):
 * - при `sort === 'newest'` сначала выбираем 300 свежих совпадений по GIN + `source_created_at DESC`,
 *   и только на них считаем `ts_rank_cd` (экономит >2.5 с на частых токенах);
 * - при `sort === 'relevance'` и `capFtsCandidates === true` (>3000 FTS-совпадений) ограничиваем
 *   кандидатов 3000 самыми свежими строками ДО расчёта `ts_rank_cd`;
 * - оптим-барьер `OFFSET 0` в подзапросе `scored_fts` гарантирует, что PostgreSQL вычисляет
 *   `ts_rank_cd(search_tsv(...))` ровно 1 раз на строку (без дублирования в `Sort Key`/`Result`)
 *   и не тащит тяжёлые колонки `title`/`body`/`keywords` в буфер сортировки.
 */
export function buildFtsLegSql(base: Prisma.Sql, p: SearchSqlParams): Prisma.Sql {
  if (p.sort === 'newest') {
    return Prisma.sql`
      SELECT ranked.source_type, ranked.source_id,
             (ranked.r / (ranked.r + 0.18::float8))::float8 AS score_base, 'fts'::text AS leg
      FROM (
        SELECT doc.source_type, doc.source_id,
               ts_rank_cd(search_tsv(doc.title, doc.body, doc.keywords), tsq.q, 5)::float8 AS r
        FROM (
          SELECT doc.source_type, doc.source_id, doc.title, doc.body, doc.keywords
          FROM search_documents doc
          CROSS JOIN tsq
          WHERE ${base}
            AND search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q
          ORDER BY doc.source_created_at DESC, doc.source_id ASC
          LIMIT 300
        ) doc
        CROSS JOIN tsq
      ) ranked
    `;
  }
  if (p.capFtsCandidates) {
    return Prisma.sql`
      SELECT ranked.source_type, ranked.source_id,
             (ranked.r / (ranked.r + 0.18::float8))::float8 AS score_base, 'fts'::text AS leg
      FROM (
        SELECT doc.source_type, doc.source_id, doc.r
        FROM (
          SELECT cand.source_type, cand.source_id, cand.source_created_at,
                 ts_rank_cd(search_tsv(cand.title, cand.body, cand.keywords), tsq.q, 5)::float8 AS r
          FROM (
            SELECT doc.source_type, doc.source_id, doc.title, doc.body, doc.keywords, doc.source_created_at
            FROM search_documents doc
            CROSS JOIN tsq
            WHERE ${base}
              AND search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q
            ORDER BY doc.source_created_at DESC, doc.source_id ASC
            LIMIT 3000
          ) cand
          CROSS JOIN tsq
          OFFSET 0
        ) doc
        ORDER BY ((doc.r / (doc.r + 0.18::float8)) * (${recencyMultiplierSql()})) DESC, doc.source_id ASC
        LIMIT 300
      ) ranked
    `;
  }
  return Prisma.sql`
    SELECT ranked.source_type, ranked.source_id,
           (ranked.r / (ranked.r + 0.18::float8))::float8 AS score_base, 'fts'::text AS leg
    FROM (
      SELECT doc.source_type, doc.source_id, doc.r
      FROM (
        SELECT doc.source_type, doc.source_id, doc.source_created_at,
               ts_rank_cd(search_tsv(doc.title, doc.body, doc.keywords), tsq.q, 5)::float8 AS r
        FROM search_documents doc
        CROSS JOIN tsq
        WHERE ${base}
          AND search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q
        OFFSET 0
      ) doc
      ORDER BY ((doc.r / (doc.r + 0.18::float8)) * (${recencyMultiplierSql()})) DESC, doc.source_id ASC
      LIMIT 300
    ) ranked
  `;
}
