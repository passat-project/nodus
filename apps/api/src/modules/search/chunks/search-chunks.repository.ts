import { Injectable } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';

import { toPgVectorLiteral } from '../../../core/ai-search/vector-math.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { KbSemanticChunkHit } from '../../../core/ports/kb-semantic-reader.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { PreparedSearchChunk } from './search-chunker.js';

/** Размер пачки строк для multi-row `INSERT ... ON CONFLICT` в `search_chunks`. */
const UPSERT_BATCH_SIZE = 50;
/** Таймаут транзакции пакетной синхронизации чанков одного источника (мс). */
const SYNC_TX_TIMEOUT_MS = 30_000;
/** Параметр точности итеративного HNSW-сканирования `pgvector` (#1251). */
export const DEFAULT_HNSW_EF_SEARCH = 100;
/** Потолок просматриваемых узлов HNSW при селективных фильтрах (`kb_page`, проект, беседа, #1264). */
export const DEFAULT_HNSW_MAX_SCAN_TUPLES = 60_000;
/** Защитный таймаут векторного HNSW-поиска внутри транзакции (мс). */
const VECTOR_SEARCH_TIMEOUT_MS = 4_000;

/** Сигнатура существующего чанка в БД для инкрементального диффа. */
export interface SearchChunkSignature {
  id: string;
  fileId: string | null;
  chunkIndex: number;
  contentSha256: string;
  embeddingModel: string;
}

/** Чанк с вычисленным вектором, готовый к upsert в `search_chunks`. */
export interface SearchChunkUpsertItem extends PreparedSearchChunk {
  embeddingModel: string;
  embedding: readonly number[];
}

interface KbChunkRawRow {
  page_id: string;
  space_id: string;
  title: string;
  heading_slug: string | null;
  heading_path: string | null;
  context_prefix: string;
  content: string;
  similarity: number;
}

/**
 * Репозиторий единой векторной таблицы `search_chunks` (`pgvector`, #1251, ADR-0062).
 *
 * Инкапсулирует все SQL-операции над `search_chunks`:
 * - инкрементальное чтение сигнатур `(file_id, chunk_index, content_sha256, embedding_model)`;
 * - транзакционный upsert изменённых и удаление устаревших чанков;
 * - каскадную очистку при удалении сущности, архивации БЗ или `confidential = true` (ADR-0050);
 * - векторный HNSW-поиск чанков БЗ с `hnsw.iterative_scan = relaxed_order` и `ef_search = 100`.
 */
@Injectable()
export class SearchChunksRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Читает сигнатуры существующих чанков источника для инкрементального сравнения. */
  async findSignaturesBySource(
    sourceType: SearchSourceType,
    sourceId: string,
  ): Promise<SearchChunkSignature[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        file_id: string | null;
        chunk_index: number;
        content_sha256: string;
        embedding_model: string;
      }>
    >(Prisma.sql`
      SELECT id, file_id, chunk_index, content_sha256, embedding_model
      FROM search_chunks
      WHERE source_type = ${sourceType}
        AND source_id = ${sourceId}::uuid
    `);
    return rows.map((row) => ({
      id: row.id,
      fileId: row.file_id,
      chunkIndex: row.chunk_index,
      contentSha256: row.content_sha256.trim(),
      embeddingModel: row.embedding_model,
    }));
  }

  /**
   * Синхронизирует чанки одного источника в транзакции:
   * удаляет устаревшие строки по `deleteIds` и выполняет батчевый multi-row upsert пачками по 50.
   * В `ON CONFLICT` используется константный SQL-литерал sentinel-UUID (совместимо с PG 18 generic plan).
   */
  async syncSourceChunks(
    upserts: readonly SearchChunkUpsertItem[],
    deleteIds: readonly string[],
  ): Promise<void> {
    if (upserts.length === 0 && deleteIds.length === 0) return;
    await this.prisma.$transaction(
      async (tx) => {
        if (deleteIds.length > 0) {
          await tx.$executeRaw(Prisma.sql`
            DELETE FROM search_chunks
            WHERE id = ANY(${[...deleteIds]}::uuid[])
          `);
        }
        for (let offset = 0; offset < upserts.length; offset += UPSERT_BATCH_SIZE) {
          const batch = upserts.slice(offset, offset + UPSERT_BATCH_SIZE);
          const rowsSql = batch.map((item) => {
            const vectorLiteral = toPgVectorLiteral(item.embedding);
            return Prisma.sql`(
              ${item.sourceType},
              ${item.sourceId}::uuid,
              ${item.fileId}::uuid,
              ${item.chunkIndex},
              ${item.page},
              ${item.headingSlug},
              ${item.headingPath},
              ${item.contextPrefix},
              ${item.content},
              ${item.contentSha256},
              ${item.embeddingModel},
              ${vectorLiteral}::halfvec,
              now()
            )`;
          });
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO search_chunks (
              source_type,
              source_id,
              file_id,
              chunk_index,
              page,
              heading_slug,
              heading_path,
              context_prefix,
              content,
              content_sha256,
              embedding_model,
              embedding,
              updated_at
            )
            VALUES ${Prisma.join(rowsSql)}
            ON CONFLICT (
              source_type,
              source_id,
              COALESCE(file_id, '00000000-0000-0000-0000-000000000000'::uuid),
              chunk_index
            )
            DO UPDATE SET
              page = EXCLUDED.page,
              heading_slug = EXCLUDED.heading_slug,
              heading_path = EXCLUDED.heading_path,
              context_prefix = EXCLUDED.context_prefix,
              content = EXCLUDED.content,
              content_sha256 = EXCLUDED.content_sha256,
              embedding_model = EXCLUDED.embedding_model,
              embedding = EXCLUDED.embedding,
              updated_at = now()
          `);
        }
      },
      { timeout: SYNC_TX_TIMEOUT_MS },
    );
  }

  /** Немедленно удаляет все чанки источника (удаление, tombstone или `confidential = true`, ADR-0050). */
  async deleteBySource(sourceType: SearchSourceType, sourceId: string): Promise<number> {
    return this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_chunks
      WHERE source_type = ${sourceType}
        AND source_id = ${sourceId}::uuid
    `);
  }

  /** Немедленно удаляет все чанки, связанные с указанными файлами (ADR-0050 / удаление файла). */
  async deleteByFileIds(fileIds: readonly string[]): Promise<number> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return 0;
    return this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_chunks
      WHERE file_id = ANY(${unique}::uuid[])
    `);
  }

  /** Удаляет чанки отвязанных вложений источника (file_id не входит в актуальный список). */
  async deleteStaleAttachmentChunks(
    sourceType: SearchSourceType,
    sourceId: string,
    activeFileIds: readonly string[],
  ): Promise<number> {
    const unique = [...new Set(activeFileIds)];
    if (unique.length === 0) {
      return this.prisma.$executeRaw(Prisma.sql`
        DELETE FROM search_chunks
        WHERE source_type = ${sourceType}
          AND source_id = ${sourceId}::uuid
          AND file_id IS NOT NULL
      `);
    }
    return this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_chunks
      WHERE source_type = ${sourceType}
        AND source_id = ${sourceId}::uuid
        AND file_id IS NOT NULL
        AND NOT (file_id = ANY(${unique}::uuid[]))
    `);
  }

  /** Удаляет все чанки статей указанной Базы знаний (архивация БЗ). */
  async deleteBySpace(spaceId: string): Promise<number> {
    return this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_chunks sc
      USING search_documents doc
      WHERE sc.source_type = 'kb_page'
        AND doc.source_type = 'kb_page'
        AND sc.source_id = doc.source_id
        AND doc.space_id = ${spaceId}::uuid
    `);
  }

  /**
   * Векторный HNSW-поиск чанков БЗ с обязательным pre-filter по `spaceIds`, `confidential = false`,
   * актуальным вложениям `attachment_file_ids` и активной `embedding_model`.
   * Включает `hnsw.iterative_scan = relaxed_order` и `hnsw.ef_search = 100` (pgvector 0.8+) через `set_config`.
   */
  async searchKbChunksByVector(opts: {
    queryVector: readonly number[];
    spaceIds: readonly string[];
    embeddingModel?: string;
    limit?: number;
    efSearch?: number;
  }): Promise<KbSemanticChunkHit[]> {
    const uniqueSpaces = [...new Set(opts.spaceIds)];
    if (uniqueSpaces.length === 0) return [];

    const rawLimit =
      typeof opts.limit === 'number' && Number.isFinite(opts.limit) ? opts.limit : 15;
    const safeLimit = Math.max(1, Math.min(50, Math.trunc(rawLimit)));
    const rawEf =
      typeof opts.efSearch === 'number' && Number.isFinite(opts.efSearch)
        ? opts.efSearch
        : DEFAULT_HNSW_EF_SEARCH;
    const safeEf = Math.max(10, Math.min(400, Math.trunc(rawEf)));
    const vectorLiteral = toPgVectorLiteral(opts.queryVector);
    const modelClause = opts.embeddingModel
      ? Prisma.sql`AND sc.embedding_model = ${opts.embeddingModel}`
      : Prisma.empty;

    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('statement_timeout', ${`${VECTOR_SEARCH_TIMEOUT_MS}ms`}, true)`,
      );
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true)`,
      );
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('hnsw.ef_search', ${String(safeEf)}, true)`,
      );
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('hnsw.max_scan_tuples', ${String(DEFAULT_HNSW_MAX_SCAN_TUPLES)}, true)`,
      );

      // Требование pgvector 0.8 + PG 18 для `relaxed_order`: материализованный CTE + `distance + 0`
      // снаружи, чтобы планировщик не протаскивал приблизительный pathkey из HNSW (#1264).
      return tx.$queryRaw<KbChunkRawRow[]>(Prisma.sql`
        WITH candidates AS MATERIALIZED (
          SELECT sc.source_id AS page_id,
                 doc.space_id,
                 doc.title,
                 sc.heading_slug,
                 sc.heading_path,
                 sc.context_prefix,
                 sc.content,
                 (sc.embedding <=> ${vectorLiteral}::halfvec)::float8 AS distance
          FROM search_chunks sc
          JOIN search_documents doc
            ON doc.source_type = sc.source_type
           AND doc.source_id = sc.source_id
          LEFT JOIN file_objects fo
            ON fo.id = sc.file_id
          WHERE sc.source_type = 'kb_page'
            AND doc.source_type = 'kb_page'
            AND doc.confidential = false
            AND doc.space_id = ANY(${uniqueSpaces}::uuid[])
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
          ORDER BY sc.embedding <=> ${vectorLiteral}::halfvec ASC
          LIMIT ${safeLimit}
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
      `);
    });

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
}
