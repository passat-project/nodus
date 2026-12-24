import type { SearchSort, SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';

export {
  attachmentTrgmCandidatesSql,
  attachmentTrgmCountUnionSql,
  attachmentTrgmLegCteSql,
  hasLongWordForAttachmentTrgm,
  mapAttachmentTrgmRows,
  type AttachmentTrgmCandidate,
  type AttachmentTrgmRawRow,
} from './search-query-attachment-trgm.sql.js';

/**
 * SQL-фрагменты постраничного FTS-поиска по тексту вложений (`file_text_pages`, #1246, #1250, #1281, #1774).
 *
 * Вынесены из `search-query.sql.ts` по инварианту I5 (≤ 300 строк):
 * - `scopedAttachmentFileIdsSql`: быстрый отбор уникальных `file_id` узкого скоупа (`conversationId` / `projectId`)
 *   до скана `file_text_pages` (включает `BitmapAnd` по `file_id` + GIN и нулевую цену при отсутствии вложений);
 * - `attachmentFtsMatchesCteSql` и `filePagesLegSql`: двухступенчатые `MATERIALIZED` CTE с ранним `LIMIT`
 *   страниц/файлов ДО одиночного GIN overlap `&&` (в `file_pages_leg` — отдельный `fp_matched_docs AS MATERIALIZED`
 *   + in-memory `unnest`, исключающий O(F²) GIN Nested Loop; в `att_matches` — независимый `LIMIT 1001` на каждый
 *   активный тип вложений `letter`/`message`/`kb_page`, чтобы пересланные чаты не вытесняли письма и БЗ);
 * - `attachmentHeadlineSql`: сборка сниппета `[скриншот]` / `[стр. N]` через `LEFT JOIN file_text_extracts`.
 */

/** Порог уникальных `file_id` узкого скоупа для передачи явным bind-массивом в `file_text_pages` (#1774). */
export const MAX_SCOPED_ATTACHMENT_FILES = 5_000;
/** Ранний кап страниц `file_text_pages` в FTS-ветках до джойна с `file_objects` и `search_documents` (#1774). */
const ATTACHMENT_FTS_PAGE_LIMIT = 1_500;
/** Ранний кап уникальных живых `file_id` до GIN-соединения `attachment_file_ids && mf.file_ids` (#1774). */
const ATTACHMENT_FTS_FILE_LIMIT = 350;
/** Потолок строк `att_matches` на каждый тип вложений (строго > `SEARCH_LIMITS.totalCap = 1000`, #1774). */
const ATTACHMENT_MATCHES_COUNT_CAP = 1_001;
/** Типы проекции, имеющие постраничный индекс вложений `file_text_pages` (#1246, #1833). */
const ATTACHMENT_SOURCE_TYPES: readonly SearchSourceType[] = [
  'letter',
  'message',
  'kb_page',
  'file',
];

/** Коэффициент насыщения для нормализованного `ts_rank_cd(..., 5)` — BM25-подобное сглаживание (#1833). */
const RANK_SATURATION_K = 0.18;
/** Понижающий множитель для совпадения только внутри PDF/OCR-вложения у писем/чатов/БЗ (#1833). */
const PARENT_ATTACHMENT_LEG_WEIGHT = 0.55;
/** Вес совпадения внутри текста самого файла для сущности `source_type = 'file'` (#1833). */
const FILE_CONTENT_LEG_WEIGHT = 0.85;

/**
 * Быстро собирает уникальные `file_id` вложений в узком скоупе (`conversationId` / `projectId`),
 * ограниченном `baseFilterSql` и запретом `confidential`/`ai_excluded` (#1774).
 * Возвращает не более `MAX_SCOPED_ATTACHMENT_FILES + 1` строк: превышение порога сигнализирует
 * о переключении на ограниченный глобальный путь без раздувания bind-параметра.
 */
export function scopedAttachmentFileIdsSql(baseFilterSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT DISTINCT f.file_id
    FROM search_documents doc
    CROSS JOIN LATERAL unnest(doc.attachment_file_ids) AS f(file_id)
    WHERE ${baseFilterSql}
      AND doc.confidential = false
      AND doc.ai_excluded = false
      AND cardinality(doc.attachment_file_ids) > 0
    LIMIT ${MAX_SCOPED_ATTACHMENT_FILES + 1}
  `;
}

/**
 * Тело CTE `att_matches` для `buildCountsSql` (#1281, #1774):
 * - при `scopedFileIds = []` или отсутствии активных типов вложений не обращается к `file_text_pages`;
 * - при непустом `scopedFileIds` добавляет `ftp.file_id = ANY($arr::uuid[])` для `BitmapAnd`;
 * - ограничивает скан `file_text_pages` (`LIMIT 1500`) → уникальных живых `file_id` (`LIMIT 350`),
 *   затем применяет `LIMIT 1001` отдельно к каждому активному типу (`letter`/`message`/`kb_page`),
 *   чтобы пересланные вложения чатов не обнуляли фасеты писем и БЗ.
 */
export function attachmentFtsMatchesCteSql(
  baseFilterSql: Prisma.Sql,
  scopedFileIds?: readonly string[],
  enabledTypes: readonly SearchSourceType[] = ATTACHMENT_SOURCE_TYPES,
): Prisma.Sql {
  const attTypes = ATTACHMENT_SOURCE_TYPES.filter((type) => enabledTypes.includes(type));
  if (attTypes.length === 0 || (scopedFileIds && scopedFileIds.length === 0)) {
    return Prisma.sql`
      SELECT NULL::text AS source_type, NULL::uuid AS source_id,
             false AS doc_fts, true AS att_fts
      WHERE false
    `;
  }
  const scopedPredicate =
    scopedFileIds && scopedFileIds.length > 0
      ? Prisma.sql`AND ftp.file_id = ANY(${[...scopedFileIds]}::uuid[])`
      : Prisma.empty;
  return Prisma.sql`
    WITH att_matched_pages AS MATERIALIZED (
      SELECT ftp.file_id, ftp.version
      FROM file_text_pages ftp
      CROSS JOIN att_tsq
      WHERE ftp.ocr_status = 'ready'
        ${scopedPredicate}
        AND to_tsvector('russian', coalesce(ftp.text, '')) @@ att_tsq.q
      LIMIT ${ATTACHMENT_FTS_PAGE_LIMIT}
    ),
    att_matched_files AS MATERIALIZED (
      SELECT array_agg(live.file_id) AS file_ids
      FROM (
        SELECT DISTINCT mp.file_id
        FROM att_matched_pages mp
        JOIN file_objects fo ON fo.id = mp.file_id
        WHERE fo.deleted_at IS NULL
          AND fo.scan_status <> 'infected'
          AND fo.version = mp.version
        LIMIT ${ATTACHMENT_FTS_FILE_LIMIT}
      ) live
    ),
    att_matched_docs AS MATERIALIZED (
      SELECT doc.source_type, doc.source_id
      FROM att_matched_files mf
      JOIN search_documents doc
        ON mf.file_ids IS NOT NULL
       AND doc.attachment_file_ids && mf.file_ids
      WHERE ${baseFilterSql}
        AND doc.confidential = false
        AND doc.ai_excluded = false
        AND cardinality(doc.attachment_file_ids) > 0
    )
    SELECT matched.source_type, matched.source_id,
           false AS doc_fts,
           true AS att_fts
    FROM unnest(${attTypes}::text[]) AS t(source_type)
    CROSS JOIN LATERAL (
      SELECT doc.source_type, doc.source_id
      FROM att_matched_docs doc
      WHERE doc.source_type = t.source_type
      LIMIT ${ATTACHMENT_MATCHES_COUNT_CAP}
    ) matched
  `;
}

/**
 * CTE постраничной FTS-ноги `file_pages_leg` (100+ стр. PDF и скриншоты, ADR-0050/ADR-0052/#1264/#1281/#1774).
 * Выносит одиночный GIN overlap `doc.attachment_file_ids && fa.file_ids` в `fp_matched_docs AS MATERIALIZED`,
 * затем соединяет его с `fp_live_files` в памяти через `unnest` — гарантирует 1 GIN-скан вместо O(F²) Nested Loop.
 */
export function filePagesLegSql(
  baseFilterSql: Prisma.Sql,
  sort: SearchSort = 'relevance',
  scopedFileIds?: readonly string[],
): Prisma.Sql {
  if (scopedFileIds && scopedFileIds.length === 0) {
    return Prisma.sql`
      file_pages_leg AS (
        SELECT NULL::text AS source_type, NULL::uuid AS source_id,
               0::float8 AS score_base, 'fts'::text AS leg
        WHERE false
      )
    `;
  }
  const scopedPredicate =
    scopedFileIds && scopedFileIds.length > 0
      ? Prisma.sql`AND ftp.file_id = ANY(${[...scopedFileIds]}::uuid[])`
      : Prisma.empty;
  const windowOrder =
    sort === 'newest'
      ? Prisma.sql`ORDER BY max(doc.source_created_at) DESC, doc.source_id ASC`
      : Prisma.sql`ORDER BY r DESC, doc.source_id ASC`;
  return Prisma.sql`
    file_pages_leg AS (
      WITH fp_matched_pages AS MATERIALIZED (
        SELECT ftp.file_id,
               ftp.version,
               ts_rank_cd(to_tsvector('russian', coalesce(ftp.text, '')), att_tsq.q, 5) AS r
        FROM file_text_pages ftp
        CROSS JOIN att_tsq
        WHERE ftp.ocr_status = 'ready'
          ${scopedPredicate}
          AND to_tsvector('russian', coalesce(ftp.text, '')) @@ att_tsq.q
        LIMIT ${ATTACHMENT_FTS_PAGE_LIMIT}
      ),
      fp_live_files AS MATERIALIZED (
        SELECT mp.file_id, max(mp.r) AS r
        FROM fp_matched_pages mp
        JOIN file_objects fo ON fo.id = mp.file_id
        WHERE fo.deleted_at IS NULL
          AND fo.scan_status <> 'infected'
          AND fo.version = mp.version
        GROUP BY mp.file_id
        ORDER BY r DESC, mp.file_id ASC
        LIMIT ${ATTACHMENT_FTS_FILE_LIMIT}
      ),
      fp_file_arr AS MATERIALIZED (
        SELECT array_agg(lf.file_id) AS file_ids
        FROM fp_live_files lf
      ),
      fp_matched_docs AS MATERIALIZED (
        SELECT doc.source_type, doc.source_id, doc.source_created_at, doc.attachment_file_ids
        FROM fp_file_arr fa
        JOIN search_documents doc
          ON fa.file_ids IS NOT NULL
         AND doc.attachment_file_ids && fa.file_ids
        WHERE ${baseFilterSql}
          AND doc.confidential = false
          AND doc.ai_excluded = false
          AND cardinality(doc.attachment_file_ids) > 0
      )
      SELECT ranked.source_type, ranked.source_id,
             (
               (ranked.r::float8 / (ranked.r::float8 + ${RANK_SATURATION_K}::float8))
               * CASE WHEN ranked.source_type = 'file' THEN ${FILE_CONTENT_LEG_WEIGHT}::float8 ELSE ${PARENT_ATTACHMENT_LEG_WEIGHT}::float8 END
             )::float8 AS score_base,
             'fts'::text AS leg
      FROM (
        SELECT doc.source_type, doc.source_id,
               max(lf.r) AS r
        FROM fp_matched_docs doc
        CROSS JOIN LATERAL unnest(doc.attachment_file_ids) AS af(file_id)
        JOIN fp_live_files lf ON lf.file_id = af.file_id
        GROUP BY doc.source_type, doc.source_id
        ${windowOrder}
        LIMIT 300
      ) ranked
    )
  `;
}

/** Подзапрос сниппета FTS по `file_text_pages` с меткой `[скриншот]` или `[стр. N]` (#1250, #1774). */
export function attachmentHeadlineSql(headlineOptions: string): Prisma.Sql {
  return Prisma.sql`
    COALESCE((
      SELECT (CASE WHEN fte.kind = 'image' THEN '[скриншот] ' ELSE '[стр. ' || ftp.page::text || '] ' END)
             || ts_headline(
               'russian',
               regexp_replace(ftp.text, E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]', '', 'g'),
               att_tsq.q,
               ${headlineOptions}
             )
      FROM file_text_pages ftp
      JOIN file_objects fo ON fo.id = ftp.file_id
      LEFT JOIN file_text_extracts fte ON fte.file_id = ftp.file_id
      WHERE ftp.file_id = ANY(s.attachment_file_ids)
        AND fo.deleted_at IS NULL
        AND fo.scan_status <> 'infected'
        AND fo.version = ftp.version
        AND ftp.ocr_status = 'ready'
        AND to_tsvector('russian', coalesce(ftp.text, '')) @@ att_tsq.q
      ORDER BY ts_rank_cd(to_tsvector('russian', coalesce(ftp.text, '')), att_tsq.q, 5) DESC,
               ftp.page ASC
      LIMIT 1
    ), '')
  `;
}
