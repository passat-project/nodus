import { toPgVectorLiteral } from '../../../core/ai-search/vector-math.js';
import type { KbSemanticChunkHit } from '../../../core/ports/kb-semantic-reader.port.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Параметр точности итеративного HNSW-сканирования `pgvector` (#1251). */
export const DEFAULT_HNSW_EF_SEARCH = 100;
/** Потолок просматриваемых узлов HNSW при селективных фильтрах (`kb_page`, проект, беседа, #1264). */
export const DEFAULT_HNSW_MAX_SCAN_TUPLES = 60_000;

/** Ограничивает целочисленный параметр поиска заданным диапазоном. */
export function clampInt(val: number | undefined, def: number, min: number, max: number): number {
  return Math.max(
    min,
    Math.min(max, Math.trunc(typeof val === 'number' && Number.isFinite(val) ? val : def)),
  );
}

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
  secretProjectIds?: readonly string[];
  embeddingModel?: string;
  safeLimit: number;
}): Prisma.Sql {
  const modelClause = opts.embeddingModel
    ? Prisma.sql`AND sc.embedding_model = ${opts.embeddingModel}`
    : Prisma.empty;
  // Query-time defense-in-depth (ADR-0050, #1709): исключаем чанки секретных проектов даже в окне лага outbox.
  const secretClause =
    opts.secretProjectIds && opts.secretProjectIds.length > 0
      ? Prisma.sql`AND (doc.project_id IS NULL OR doc.project_id <> ALL(${[...opts.secretProjectIds]}::uuid[]))`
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
        AND doc.ai_excluded = false
        AND doc.space_id = ANY(${[...opts.uniqueSpaces]}::uuid[])
        ${secretClause}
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

/** Минимальный транзакционный раннер БД для HNSW-поиска (без привязки к `PrismaService`). */
export interface KbVectorTxRunner {
  $transaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { timeout?: number },
  ): Promise<T>;
}

/** Выполняет транзакционный векторный HNSW-поиск чанков БЗ с `hnsw.iterative_scan` и таймаутом. */
export async function executeSearchKbChunksByVector(
  db: KbVectorTxRunner,
  opts: {
    queryVector: readonly number[];
    spaceIds: readonly string[];
    secretProjectIds?: readonly string[];
    embeddingModel?: string;
    limit?: number;
    efSearch?: number;
  },
): Promise<KbSemanticChunkHit[]> {
  const uniqueSpaces = [...new Set(opts.spaceIds)];
  if (uniqueSpaces.length === 0) return [];
  const safeLimit = clampInt(opts.limit, 15, 1, 50);
  const safeEf = clampInt(opts.efSearch, DEFAULT_HNSW_EF_SEARCH, 10, 400);
  const vectorLiteral = toPgVectorLiteral(opts.queryVector);
  const rows = await db.$transaction(
    async (tx) => {
      await tx.$executeRaw(Prisma.sql`
        SELECT set_config('statement_timeout', '4000ms', true),
               set_config('hnsw.iterative_scan', 'relaxed_order', true),
               set_config('hnsw.ef_search', ${String(safeEf)}, true),
               set_config('hnsw.max_scan_tuples', ${String(DEFAULT_HNSW_MAX_SCAN_TUPLES)}, true)
      `);
      return tx.$queryRaw<KbChunkRawRow[]>(
        buildSearchKbChunksByVectorSql({
          vectorLiteral,
          uniqueSpaces,
          secretProjectIds: opts.secretProjectIds,
          embeddingModel: opts.embeddingModel,
          safeLimit,
        }),
      );
    },
    { timeout: 6_500 },
  );
  return mapKbChunkRows(rows);
}
