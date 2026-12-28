import { Prisma } from '../../generated/prisma/client.js';
import {
  attachmentFtsMatchesCteSql,
  attachmentTrgmCountUnionSql,
} from './search-query-attachments.sql.js';
import { baseFilter, exactCondition, type SearchSqlParams } from './search-query-filters.sql.js';
import { buildAttachmentTsqExpr, buildTsqExpr } from './search-query-tsq.sql.js';

/**
 * Счётчики по типам для `total`/фасетов (#952 Р14, #1281, #1695, #1964):
 * каждая нога (`doc_fts_matches`, `doc_exact_matches`, опциональные `doc_trgm_matches` /
 * `doc_cp_matches` и `att_matches`) вынесена в отдельный CTE и объединяется через `UNION ALL`.
 *
 * Почему это критично на 1.7M+ строк (#1695): склейка `exactCondition OR search_tsv(...) @@ tsq.q`
 * в одном `WHERE` заставляла PostgreSQL при `BitmapOr` заново вычислять `to_tsvector()` на CPU
 * для десятков тысяч строк в `Filter` (~2.7–3+ с → `SEARCH_TIMEOUT`). Раздельные CTE дают чистый
 * GIN-скан без пересчёта `to_tsvector()` в `Filter` и `SELECT` (~30–110 мс — ускорение >20×).
 */
export function buildCountsSql(p: SearchSqlParams, includeTrigram: boolean): Prisma.Sql {
  const base = baseFilter(p);
  const trgmCte = includeTrigram
    ? Prisma.sql`,
        doc_trgm_matches AS (
          SELECT doc.source_type, doc.source_id, false AS doc_fts, false AS att_fts
          FROM search_documents doc
          WHERE ${base}
            AND ${p.q} <% doc.title
        )`
    : Prisma.empty;
  const trgmUnion = includeTrigram
    ? Prisma.sql`UNION ALL SELECT * FROM doc_trgm_matches`
    : Prisma.empty;
  const cpCte =
    p.counterpartyIds.length === 0
      ? Prisma.empty
      : Prisma.sql`,
        doc_cp_matches AS (
          SELECT doc.source_type, doc.source_id, false AS doc_fts, false AS att_fts
          FROM search_documents doc
          WHERE ${base}
            AND doc.counterparty_id = ANY(${[...p.counterpartyIds]}::uuid[])
        )`;
  const cpUnion =
    p.counterpartyIds.length === 0
      ? Prisma.empty
      : Prisma.sql`UNION ALL SELECT * FROM doc_cp_matches`;
  const attTrgmUnion = attachmentTrgmCountUnionSql(base, p.attachmentTrgmHits ?? []);

  return Prisma.sql`
    WITH tsq AS (SELECT ${buildTsqExpr(p.q)} AS q),
    att_tsq AS (SELECT ${buildAttachmentTsqExpr(p.q)} AS q),
    doc_fts_matches AS (
      SELECT doc.source_type, doc.source_id, true AS doc_fts, false AS att_fts
      FROM search_documents doc, tsq
      WHERE ${base}
        AND search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q
    ),
    doc_exact_matches AS (
      SELECT doc.source_type, doc.source_id, false AS doc_fts, false AS att_fts
      FROM search_documents doc
      WHERE ${base}
        AND ${exactCondition(p)}
    )${trgmCte}${cpCte},
    att_matches AS (${attachmentFtsMatchesCteSql(base, p.scopedAttachmentFileIds, p.enabledTypes)}),
    combined AS (
      SELECT source_type, source_id, bool_or(doc_fts) AS doc_fts, bool_or(att_fts) AS att_fts
      FROM (
        SELECT * FROM doc_fts_matches
        UNION ALL SELECT * FROM doc_exact_matches
        ${trgmUnion}
        ${cpUnion}
        UNION ALL SELECT * FROM att_matches
        ${attTrgmUnion}
      ) u
      GROUP BY source_type, source_id
    )
    SELECT source_type, count(*)::int AS cnt,
           count(*) FILTER (WHERE doc_fts OR att_fts)::int AS fts_cnt,
           count(*) FILTER (WHERE att_fts)::int AS att_fts_cnt
    FROM combined
    GROUP BY source_type
  `;
}
