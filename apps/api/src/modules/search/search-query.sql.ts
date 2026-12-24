import { Prisma } from '../../generated/prisma/client.js';
import { SEARCH_SNIPPET_END, SEARCH_SNIPPET_START } from '@nodus/contracts';
import {
  attachmentFtsMatchesCteSql,
  attachmentHeadlineSql,
  attachmentTrgmCountUnionSql,
  attachmentTrgmLegCteSql,
  filePagesLegSql,
} from './search-query-attachments.sql.js';
import {
  baseFilter,
  exactCondition,
  exactStrictCondition,
  recencyMultiplierSql,
  type SearchSqlParams,
} from './search-query-filters.sql.js';
import {
  buildAttachmentTsqExpr,
  buildExactTsqExpr,
  buildPhraseTsqExpr,
  buildTsqExpr,
  cursorPredicateSql,
  type SearchCursor,
} from './search-query-tsq.sql.js';

export { baseFilter, exactCondition, type SearchCursor, type SearchSqlParams };

const HEADLINE_OPTIONS = `StartSel=${SEARCH_SNIPPET_START},StopSel=${SEARCH_SNIPPET_END},MaxWords=24,MinWords=8,MaxFragments=2`;

/** CTE ног и слияние по (source_type, source_id). Внутри ног фильтруем строго по `p.types` ДО `LIMIT` (#1264). */
function ctePrefix(p: SearchSqlParams): Prisma.Sql {
  const base = baseFilter(p, p.types);
  const attTrgmHits = p.attachmentTrgmHits ?? [];
  const attTrgmLeg = attachmentTrgmLegCteSql(attTrgmHits);
  const attTrgmUnion =
    attTrgmHits.length === 0 ? Prisma.empty : Prisma.sql`UNION ALL SELECT * FROM att_trgm_leg`;
  const ftsWindowOrder =
    p.sort === 'newest'
      ? Prisma.sql`ORDER BY doc.source_created_at DESC, doc.source_id ASC`
      : Prisma.sql`ORDER BY ((fts_r.r / (fts_r.r + 0.18::float8)) * (${recencyMultiplierSql()})) DESC, doc.source_id ASC`;
  const counterpartyLeg =
    p.counterpartyIds.length === 0
      ? Prisma.empty
      : Prisma.sql`,
        cp_leg AS (
          SELECT doc.source_type, doc.source_id, 0.75::float8 AS score_base, 'cp'::text AS leg
          FROM search_documents doc
          WHERE ${base}
            AND doc.counterparty_id = ANY(${[...p.counterpartyIds]}::uuid[])
          ORDER BY doc.source_created_at DESC, doc.source_id ASC
          LIMIT 300
        )`;
  const counterpartyUnion =
    p.counterpartyIds.length === 0 ? Prisma.empty : Prisma.sql`UNION ALL SELECT * FROM cp_leg`;
  return Prisma.sql`
    WITH tsq AS (SELECT ${buildTsqExpr(p.q)} AS q),
    exact_tsq AS (SELECT ${buildExactTsqExpr(p.q)} AS q),
    phrase_tsq AS (SELECT ${buildPhraseTsqExpr(p.q)} AS q),
    att_tsq AS (SELECT ${buildAttachmentTsqExpr(p.q)} AS q),
    exact_leg AS (
      SELECT doc.source_type, doc.source_id,
             CASE WHEN ${exactStrictCondition(p)} THEN 1.0::float8 ELSE 0.72::float8 END AS score_base,
             CASE WHEN ${exactStrictCondition(p)} THEN 'exact_strict'::text ELSE 'exact_prefix'::text END AS leg
      FROM search_documents doc
      WHERE ${base}
        AND ${exactCondition(p)}
      ORDER BY (${exactStrictCondition(p)}) DESC, doc.source_created_at DESC, doc.source_id ASC
      LIMIT 1000
    ),
    fts_leg AS (
      SELECT ranked.source_type, ranked.source_id,
             (ranked.r / (ranked.r + 0.18::float8))::float8 AS score_base, 'fts'::text AS leg
      FROM (
        SELECT doc.source_type, doc.source_id, fts_r.r
        FROM search_documents doc
        CROSS JOIN tsq
        -- LATERAL вычисляет дорогой ts_rank_cd(search_tsv(...)) строго один раз на строку (#1833).
        CROSS JOIN LATERAL (
          SELECT ts_rank_cd(search_tsv(doc.title, doc.body, doc.keywords), tsq.q, 5)::float8 AS r
        ) fts_r
        WHERE ${base}
          AND search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q
        ${ftsWindowOrder}
        LIMIT 300
      ) ranked
    ),
    ${filePagesLegSql(base, p.sort, p.scopedAttachmentFileIds)},
    trgm_leg AS (
      ${
        p.disableTitleTrigram
          ? Prisma.sql`SELECT NULL::text AS source_type, NULL::uuid AS source_id, 0::float8 AS score_base, 'trgm'::text AS leg WHERE false`
          : Prisma.sql`
              SELECT doc.source_type, doc.source_id,
                     (word_similarity(${p.q}, doc.title) * 0.45)::float8 AS score_base,
                     'trgm'::text AS leg
              FROM search_documents doc
              WHERE ${base}
                AND (
                  SELECT count(*) FROM (
                    SELECT source_type, source_id FROM fts_leg
                    UNION
                    SELECT source_type, source_id FROM file_pages_leg
                  ) fts_unique
                ) < 5
                AND ${p.q} <% doc.title
              ORDER BY word_similarity(${p.q}, doc.title) DESC
              LIMIT 100
            `
      }
    )${attTrgmLeg}${counterpartyLeg},
    legs AS (
      SELECT * FROM exact_leg
      UNION ALL SELECT * FROM fts_leg
      UNION ALL SELECT * FROM file_pages_leg
      UNION ALL SELECT * FROM trgm_leg
      ${attTrgmUnion}
      ${counterpartyUnion}
    ),
    merged AS (
      SELECT source_type, source_id, max(score_base) AS base,
             bool_or(leg IN ('exact_strict', 'exact_prefix')) AS exact_leg,
             bool_or(leg = 'exact_strict') AS strict_exact_leg,
             bool_or(leg = 'fts') AS fts_leg,
             bool_or(leg = 'trgm') AS trgm_leg,
             bool_or(leg = 'cp') AS cp_leg
      FROM legs
      GROUP BY source_type, source_id
    )
  `;
}

/** Счётчики по типам для `total`/фасетов — все фильтры, КРОМЕ выбранных
 *  типов, и полный предикат совпадения (без окон ног): иначе на общих словах
 *  `total` упирался бы в окно FTS-ноги (300), а не в кап 1000 (Р14, #952).
 *  Ветка вложений (`att_matches`) и триграмм вложений (`attTrgmUnion`) вынесены
 *  в отдельные CTE с `UNION ALL` + `GROUP BY` (#1281), чтобы не ломать `BitmapOr`
 *  по индексам `search_documents` коррелированным `OR EXISTS`. */
export function buildCountsSql(p: SearchSqlParams, includeTrigram: boolean): Prisma.Sql {
  const base = baseFilter(p);
  const trigram = includeTrigram ? Prisma.sql`OR ${p.q} <% doc.title` : Prisma.empty;
  const attTrgmUnion = attachmentTrgmCountUnionSql(base, p.attachmentTrgmHits ?? []);
  const counterparty =
    p.counterpartyIds.length === 0
      ? Prisma.empty
      : Prisma.sql`OR doc.counterparty_id = ANY(${[...p.counterpartyIds]}::uuid[])`;
  return Prisma.sql`
    WITH tsq AS (SELECT ${buildTsqExpr(p.q)} AS q),
    att_tsq AS (SELECT ${buildAttachmentTsqExpr(p.q)} AS q),
    doc_matches AS (
      SELECT doc.source_type, doc.source_id,
             (search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q) AS doc_fts,
             false AS att_fts
      FROM search_documents doc, tsq
      WHERE ${base}
        AND (${exactCondition(p)} OR search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q ${trigram} ${counterparty})
    ),
    att_matches AS (${attachmentFtsMatchesCteSql(base, p.scopedAttachmentFileIds, p.enabledTypes)}),
    combined AS (
      SELECT source_type, source_id, bool_or(doc_fts) AS doc_fts, bool_or(att_fts) AS att_fts
      FROM (SELECT * FROM doc_matches UNION ALL SELECT * FROM att_matches ${attTrgmUnion}) u
      GROUP BY source_type, source_id
    )
    SELECT source_type, count(*)::int AS cnt,
           count(*) FILTER (WHERE doc_fts OR att_fts)::int AS fts_cnt,
           count(*) FILTER (WHERE att_fts)::int AS att_fts_cnt
    FROM combined
    GROUP BY source_type
  `;
}

/** Страница выдачи: скоринг, причины, сниппет, курсор. */
export function buildPageSql(p: SearchSqlParams): Prisma.Sql {
  const types = Prisma.sql`doc.source_type = ANY(${[...p.types]}::text[])`;
  const cursor = cursorPredicateSql(p.cursor);
  const order =
    p.sort === 'relevance'
      ? Prisma.sql`ORDER BY s.score_int DESC, s.source_type ASC, s.source_id ASC`
      : Prisma.sql`ORDER BY s.source_created_at DESC, s.source_type ASC, s.source_id ASC`;
  return Prisma.sql`
    ${ctePrefix(p)}
    , scored AS (
      SELECT doc.source_type, doc.source_id, doc.title, doc.body, doc.keywords, doc.payload,
             doc.source_created_at, doc.author_id, doc.participant_ids,
             doc.confidential, doc.ai_excluded, doc.attachment_file_ids,
             m.exact_leg, m.fts_leg, m.trgm_leg, m.cp_leg,
             hits.title_hit,
             hits.body_hit,
             LEAST(100000, GREATEST(0, round(
               35000.0
               * m.base
               * CASE doc.source_type
                   WHEN 'project' THEN 1.10 WHEN 'employee' THEN 1.10
                   WHEN 'task' THEN 1.05 WHEN 'letter' THEN 1.05 WHEN 'project_node' THEN 1.05 WHEN 'kb_page' THEN 1.05
                   WHEN 'file' THEN 1.00
                   ELSE 0.95
                 END
               * CASE
                   WHEN m.strict_exact_leg THEN 1.45
                   WHEN m.exact_leg THEN 1.15
                   ELSE 1.0
                 END
               * CASE
                   WHEN hits.title_hit THEN 1.25
                   WHEN hits.body_hit THEN 1.15
                   ELSE 1.0
                 END
               * CASE
                   WHEN vec.doc_tsv @@ exact_tsq.q THEN 1.20
                   ELSE 1.0
                 END
               * CASE
                   WHEN phrase_tsq.q IS NOT NULL
                    AND vec.doc_tsv @@ phrase_tsq.q
                   THEN 1.35
                   ELSE 1.0
                 END
               ${
                 p.boostProjectId
                   ? Prisma.sql`* CASE WHEN doc.project_id = ${p.boostProjectId}::uuid THEN 1.35 ELSE 1.0 END`
                   : Prisma.empty
               }
               * (${recencyMultiplierSql()})
               * CASE
                   WHEN doc.source_type IN ('task','letter') AND doc.participant_ids @> ARRAY[${p.actorId}]::uuid[]
                   THEN 1.10
                   WHEN doc.source_type = 'message' AND doc.author_id = ${p.actorId}::uuid
                   THEN 1.12
                   ELSE 1.0
                 END
             )))::int AS score_int
      FROM search_documents doc
      JOIN merged m ON m.source_type = doc.source_type AND m.source_id = doc.source_id
      CROSS JOIN tsq
      CROSS JOIN exact_tsq
      CROSS JOIN phrase_tsq
      -- LATERAL вычисляет tsvector один раз на кандидата merged вместо повторных вызовов (#1833).
      CROSS JOIN LATERAL (
        SELECT
          to_tsvector('russian', doc.title) AS title_tsv,
          to_tsvector('russian', doc.body) AS body_tsv,
          search_tsv(doc.title, doc.body, doc.keywords) AS doc_tsv
      ) vec
      CROSS JOIN LATERAL (
        SELECT
          (
            lower(doc.title) = lower(${p.q})
            OR lower(doc.title) LIKE lower(${p.likePrefix}) ESCAPE '\\'
            OR vec.title_tsv @@ tsq.q
          ) AS title_hit,
          (vec.body_tsv @@ tsq.q) AS body_hit
      ) hits
      WHERE ${types}
    )
    SELECT s.source_type, s.source_id, s.title, s.body, s.payload, s.source_created_at,
           -- Микросекунды для курсора (#1328): JS Date отсекает до мс, а в БД
           -- timestamptz хранит мкс — курсор в мс терял строки той же милли-
           -- секунды на границе страницы.
           to_char(s.source_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso,
           s.author_id, s.participant_ids, s.score_int,
           s.exact_leg, s.fts_leg, s.trgm_leg, s.cp_leg,
           s.title_hit,
           s.body_hit,
           (
             ${p.digits ? Prisma.sql`(s.source_type = 'task' AND s.payload->>'number' = ${p.digits}) OR ` : Prisma.empty}
             s.payload->>'regNumber' = ${p.q}
             OR s.payload->>'code' = ${p.q}
           ) AS number_hit,
           (
             s.source_type <> 'employee'
             AND EXTRACT(EPOCH FROM (now() - s.source_created_at)) <
               CASE s.source_type
                 WHEN 'message' THEN 302400
                 WHEN 'project' THEN 3888000
                 ELSE 1296000
               END
           ) AS recent_hit,
           CASE
             WHEN s.source_type = 'file' AND s.confidential = false AND s.ai_excluded = false AND cardinality(s.attachment_file_ids) > 0
             THEN COALESCE(
               NULLIF(${attachmentHeadlineSql(HEADLINE_OPTIONS)}, ''),
               CASE
                 WHEN s.body_hit THEN ts_headline('russian', s.body, tsq.q, ${HEADLINE_OPTIONS})
                 ELSE ''
               END
             )
             WHEN s.body_hit
             THEN ts_headline('russian', s.body, tsq.q, ${HEADLINE_OPTIONS})
             WHEN s.confidential = false AND s.ai_excluded = false AND cardinality(s.attachment_file_ids) > 0
             THEN COALESCE(
               NULLIF(${attachmentHeadlineSql(HEADLINE_OPTIONS)}, ''),
               CASE
                 WHEN to_tsvector('russian', s.keywords) @@ tsq.q
                 THEN ts_headline('russian', s.keywords, tsq.q, ${HEADLINE_OPTIONS})
                 ELSE ''
               END
             )
             WHEN to_tsvector('russian', s.keywords) @@ tsq.q
             THEN ts_headline('russian', s.keywords, tsq.q, ${HEADLINE_OPTIONS})
             ELSE ''
           END AS body_headline
    FROM scored s, tsq, att_tsq
    ${cursor}
    ${order}
    LIMIT ${p.limit + 1}
  `;
}
