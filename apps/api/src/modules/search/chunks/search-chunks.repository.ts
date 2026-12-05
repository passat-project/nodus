import { Injectable } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';

import { toPgVectorLiteral } from '../../../core/ai-search/vector-math.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { KbSemanticChunkHit } from '../../../core/ports/kb-semantic-reader.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { PreparedSearchChunk } from './search-chunker.js';

/** Sentinel-UUID для нормализации `NULL file_id` в expression unique index `search_chunks_identity_uidx`. */
const SENTINEL_FILE_ID = '00000000-0000-0000-0000-000000000000';
/** Параметр точности итеративного HNSW-сканирования `pgvector` (#1251). */
export const DEFAULT_HNSW_EF_SEARCH = 100;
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
   * удаляет устаревшие строки по `deleteIds` и выполняет идемпотентный upsert новых/изменённых.
   */
  async syncSourceChunks(
    upserts: readonly SearchChunkUpsertItem[],
    deleteIds: readonly string[],
  ): Promise<void> {
    if (upserts.length === 0 && deleteIds.length === 0) return;
    await this.prisma.$transaction(async (tx) => {
      if (deleteIds.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM search_chunks
          WHERE id = ANY(${[...deleteIds]}::uuid[])
        `);
      }
      for (const item of upserts) {
        const vectorLiteral = toPgVectorLiteral(item.embedding);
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
          VALUES (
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
            ${vectorLiteral}::vector,
            now()
          )
          ON CONFLICT (
            source_type,
            source_id,
            COALESCE(file_id, ${SENTINEL_FILE_ID}::uuid),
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
    });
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
   * Векторный HNSW-поиск чанков БЗ с обязательным pre-filter по `spaceIds` и `confidential = false`.
   * Включает `hnsw.iterative_scan = relaxed_order` и `hnsw.ef_search = 100` (pgvector 0.8+),
   * чтобы отфильтрованные правами запросы не теряли recall на малых БЗ.
   */
  async searchKbChunksByVector(opts: {
    queryVector: readonly number[];
    spaceIds: readonly string[];
    limit?: number;
    efSearch?: number;
  }): Promise<KbSemanticChunkHit[]> {
    const uniqueSpaces = [...new Set(opts.spaceIds)];
    if (uniqueSpaces.length === 0) return [];

    const safeLimit = Math.max(1, Math.min(50, Math.trunc(opts.limit ?? 15)));
    const safeEf = Math.max(10, Math.min(400, Math.trunc(opts.efSearch ?? DEFAULT_HNSW_EF_SEARCH)));
    const vectorLiteral = toPgVectorLiteral(opts.queryVector);

    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${VECTOR_SEARCH_TIMEOUT_MS}ms'`);
      await tx.$executeRawUnsafe(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
      await tx.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = ${safeEf}`);

      return tx.$queryRaw<KbChunkRawRow[]>(Prisma.sql`
        SELECT sc.source_id AS page_id,
               doc.space_id,
               doc.title,
               sc.heading_slug,
               sc.heading_path,
               sc.context_prefix,
               sc.content,
               GREATEST(0.0, LEAST(1.0, 1.0 - (sc.embedding <=> ${vectorLiteral}::vector)))::float8 AS similarity
        FROM search_chunks sc
        JOIN search_documents doc
          ON doc.source_type = sc.source_type
         AND doc.source_id = sc.source_id
        WHERE sc.source_type = 'kb_page'
          AND doc.source_type = 'kb_page'
          AND doc.confidential = false
          AND doc.space_id = ANY(${uniqueSpaces}::uuid[])
        ORDER BY sc.embedding <=> ${vectorLiteral}::vector ASC
        LIMIT ${safeLimit}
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
