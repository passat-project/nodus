import type { KbSemanticChunkHit } from '../../../core/ports/kb-semantic-reader.port.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Сырая строка HNSW-выборки чанка БЗ из `search_chunks`. */
export interface KbChunkRawRow {
  page_id: string;
  space_id: string;
  title: string;
  heading_slug: string | null;
  heading_path: string | null;
  context_prefix: string;
  content: string;
  similarity: number;
}

/** Маппит сырые SQL-строки векторного поиска БЗ в `KbSemanticChunkHit[]`. */
export function mapKbChunkRows(rows: readonly KbChunkRawRow[]): KbSemanticChunkHit[] {
  return rows.map((row) => ({
    pageId: row.page_id,
    spaceId: row.space_id,
    title: row.title,
    headingSlug: row.heading_slug,
    headingPath: row.heading_path,
    contextPrefix: row.context_prefix,
    content: row.content,
    similarity: Number(row.similarity),
  }));
}

/** SQL векторного HNSW-поиска чанков БЗ (материализованный CTE + `distance + 0` под pgvector 0.8 / PG 18). */
export function buildSearchKbChunksByVectorSql(opts: {
  vectorLiteral: string;
  uniqueSpaces: readonly string[];
  embeddingModel?: string;
  safeLimit: number;
}): Prisma.Sql {
  const modelClause = opts.embeddingModel
    ? Prisma.sql`AND sc.embedding_model = ${opts.embeddingModel}`
    : Prisma.empty;
  return Prisma.sql`
    WITH candidates AS MATERIALIZED (
      SELECT sc.source_id AS page_id,
             doc.space_id,
             doc.title,
             sc.heading_slug,
             sc.heading_path,
             sc.context_prefix,
             sc.content,
             (sc.embedding <=> ${opts.vectorLiteral}::halfvec)::float8 AS distance
      FROM search_chunks sc
      JOIN search_documents doc
        ON doc.source_type = sc.source_type
       AND doc.source_id = sc.source_id
      LEFT JOIN file_objects fo
        ON fo.id = sc.file_id
      WHERE sc.source_type = 'kb_page'
        AND doc.source_type = 'kb_page'
        AND doc.confidential = false
        AND doc.space_id = ANY(${[...opts.uniqueSpaces]}::uuid[])
        AND (
          sc.file_id IS NULL
          OR (
            sc.file_id = ANY(doc.attachment_file_ids)
            AND fo.id IS NOT NULL
            AND fo.deleted_at IS NULL
            AND fo.scan_status <> 'infected'
          )
        )
        ${modelClause}
      ORDER BY sc.embedding <=> ${opts.vectorLiteral}::halfvec ASC
      LIMIT ${opts.safeLimit}
    )
    SELECT c.page_id,
           c.space_id,
           c.title,
           c.heading_slug,
           c.heading_path,
           c.context_prefix,
           c.content,
           GREATEST(0.0, LEAST(1.0, 1.0 - c.distance))::float8 AS similarity
    FROM candidates c
    ORDER BY c.distance + 0 ASC, c.page_id ASC
  `;
}
