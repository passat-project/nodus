import type { SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { baseFilter, type SearchSqlParams } from './search-query.sql.js';
import type { SearchDocKey, VectorCandidateChunk } from './search-rrf.js';

/**
 * Параметризованный SQL векторной ноги гибридного поиска `mode=semantic` (#1252, ADR-0052, ADR-0062).
 *
 * Гарантии безопасности и recall:
 * - Использует ту же формулу `baseFilter(params)` (pre-filter RBAC/видимости) + `doc.confidential = false`
 *   (ADR-0050) + `sc.embedding_model = activeModel` + проверку живого незаражённого файла `file_objects` (#1264);
 * - Выполняется в транзакции с `set_config` (`hnsw.iterative_scan = relaxed_order`, `ef_search = 100`,
 *   `max_scan_tuples = 60000`) и внешней досортировкой `distance + 0` под PostgreSQL 18;
 * - При запросах строго по БЗ (`restrictToKbSpaces` или `types=['kb_page']`) подставляет константный
 *   литерал `sc.source_type = 'kb_page'` для задействования partial HNSW-индекса `search_chunks_kb_embedding_hnsw_idx`.
 * - Чанки схлопываются к родительскому документу `(source_type, source_id)` по минимальному косинусному
 *   расстоянию с сохранением лучшего чанка (`content`, `page`, `file_id`, `heading_slug`, `heading_path`).
 */

/** Сырая строка лучшего векторного чанка из `search_chunks`. */
export interface VectorCandidateRawRow {
  source_type: SearchSourceType;
  source_id: string;
  file_id: string | null;
  page: number | null;
  heading_slug: string | null;
  heading_path: string | null;
  context_prefix: string;
  content: string;
  similarity: number;
  file_kind: string | null;
  cluster_message_ids: string[] | null;
}

/** Сырая строка проекции `search_documents` для кандидатов, пришедших только из векторной ветки. */
export interface SemanticDocRawRow {
  source_type: SearchSourceType;
  source_id: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  source_created_at: Date;
  author_id: string | null;
  participant_ids: string[];
  recent_hit: boolean;
}

/**
 * Запрос топ-K уникальных документов по косинусному расстоянию `search_chunks` с жёстким pre-filter.
 * Сначала берёт `chunkScanLimit` ближайших чанков (`safeDocLimit * 9`, потолок 360), затем схлопывает по
 * `(source_type, source_id)` через `DISTINCT ON` и сортирует снаружи по `distance + 0`.
 */
export function buildVectorCandidatesSql(
  params: SearchSqlParams,
  opts: {
    vectorLiteral: string;
    embeddingModel: string;
    docLimit: number;
  },
): Prisma.Sql {
  const safeDocLimit = Math.max(1, Math.min(100, Math.trunc(opts.docLimit)));
  const chunkScanLimit = Math.min(360, safeDocLimit * 9);
  const selectedTypes = [...params.types];
  // Константный литерал позволяет планировщику PG 18 выбрать partial HNSW `search_chunks_kb_embedding_hnsw_idx` (#1264).
  const kbOnly =
    Boolean(params.restrictToKbSpaces) ||
    (selectedTypes.length === 1 && selectedTypes[0] === 'kb_page');
  const typeFilterSql = kbOnly
    ? Prisma.sql`AND sc.source_type = 'kb_page' AND doc.source_type = 'kb_page'`
    : Prisma.sql`AND sc.source_type = ANY(${selectedTypes}::text[]) AND doc.source_type = ANY(${selectedTypes}::text[])`;

  return Prisma.sql`
    WITH ranked_chunks AS MATERIALIZED (
      SELECT sc.source_type,
             sc.source_id,
             sc.file_id,
             sc.chunk_index,
             sc.page,
             sc.heading_slug,
             sc.heading_path,
             sc.context_prefix,
             sc.content,
             sc.cluster_message_ids,
             GREATEST(0.0, LEAST(1.0, 1.0 - (sc.embedding <=> ${opts.vectorLiteral}::halfvec)))::float8 AS similarity,
             (sc.embedding <=> ${opts.vectorLiteral}::halfvec)::float8 AS distance
      FROM search_chunks sc
      JOIN search_documents doc
        ON doc.source_type = sc.source_type
       AND doc.source_id = sc.source_id
      LEFT JOIN file_objects fo
        ON fo.id = sc.file_id
      WHERE ${baseFilter(params, selectedTypes)}
        ${typeFilterSql}
        AND doc.confidential = false
        AND doc.ai_excluded = false
        AND sc.embedding_model = ${opts.embeddingModel}
        AND (
          sc.file_id IS NULL
          OR (
            sc.file_id = ANY(doc.attachment_file_ids)
            AND fo.id IS NOT NULL
            AND fo.deleted_at IS NULL
            AND fo.scan_status <> 'infected'
          )
        )
      ORDER BY sc.embedding <=> ${opts.vectorLiteral}::halfvec ASC
      LIMIT ${chunkScanLimit}
    ),
    best_per_doc AS (
      SELECT DISTINCT ON (rc.source_type, rc.source_id)
             rc.source_type,
             rc.source_id,
             rc.file_id,
             rc.page,
             rc.heading_slug,
             rc.heading_path,
             rc.context_prefix,
             rc.content,
             rc.cluster_message_ids,
             rc.similarity,
             rc.distance
      FROM ranked_chunks rc
      ORDER BY rc.source_type, rc.source_id, rc.distance ASC, rc.file_id NULLS FIRST, rc.chunk_index ASC
    )
    SELECT b.source_type,
           b.source_id,
           b.file_id,
           b.page,
           b.heading_slug,
           b.heading_path,
           b.context_prefix,
           b.content,
           b.similarity,
           fte.kind AS file_kind,
           b.cluster_message_ids
    FROM best_per_doc b
    LEFT JOIN file_text_extracts fte ON fte.file_id = b.file_id
    ORDER BY b.distance + 0 ASC, b.source_type ASC, b.source_id ASC
    LIMIT ${safeDocLimit}
  `;
}

/** Маппит сырые SQL-строки векторной ноги в типизированные `VectorCandidateChunk`. */
export function mapVectorCandidateRows(
  rows: readonly VectorCandidateRawRow[],
): VectorCandidateChunk[] {
  return rows.map((row) => ({
    sourceType: row.source_type,
    sourceId: row.source_id,
    fileId: row.file_id,
    page: row.page,
    headingSlug: row.heading_slug,
    headingPath: row.heading_path,
    contextPrefix: row.context_prefix,
    content: row.content,
    similarity: Number(row.similarity),
    fileKind: row.file_kind,
    ...(row.cluster_message_ids && row.cluster_message_ids.length > 0
      ? { clusterMessageIds: row.cluster_message_ids }
      : {}),
  }));
}

/**
 * Догружает полные строки `search_documents` для векторных кандидатов, не попавших в лексический топ-40.
 * Повторно применяет `baseFilter(params)` и `doc.confidential = false` (defense-in-depth).
 */
export function buildSemanticDocsByKeysSql(
  params: SearchSqlParams,
  keys: readonly SearchDocKey[],
): Prisma.Sql {
  const pairs = keys.map((key) => Prisma.sql`(${key.sourceType}::text, ${key.sourceId}::uuid)`);
  return Prisma.sql`
    SELECT doc.source_type,
           doc.source_id,
           doc.title,
           doc.body,
           doc.payload,
           doc.source_created_at,
           doc.author_id,
           doc.participant_ids,
           (
             doc.source_type <> 'employee'
             AND EXTRACT(EPOCH FROM (now() - doc.source_created_at)) <
               CASE doc.source_type
                 WHEN 'message' THEN 302400
                 WHEN 'project' THEN 3888000
                 ELSE 1296000
               END
           ) AS recent_hit
    FROM search_documents doc
    WHERE ${baseFilter(params)}
      AND doc.confidential = false
      AND doc.ai_excluded = false
      AND (doc.source_type, doc.source_id) IN (${Prisma.join(pairs)})
  `;
}
