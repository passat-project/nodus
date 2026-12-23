import { Prisma } from '../../../generated/prisma/client.js';
import type { SearchChunkSignature } from './search-chunks.types.js';

export {
  buildDeleteStaleAttachmentChunksBatchSql,
  buildInspectDocsStatusSql,
  buildLockNonConfidentialDocsSql,
  buildUpsertChunksBatchSql,
  classifySkippedChunkBatch,
} from './search-chunks-upsert.sql.js';

/** Сырая строка сигнатуры чанка источника из `search_chunks`. */
export interface RawSourceSignatureRow {
  id: string;
  source_id: string;
  file_id: string | null;
  chunk_index: number;
  content_sha256: string;
  embedding_model: string;
}

/** Маппит сырые SQL-строки сигнатур источника в типизированный список. */
export function mapSourceSignatureRows(
  rows: readonly RawSourceSignatureRow[],
): SearchChunkSignature[] {
  return rows.map((row) => ({
    id: row.id,
    sourceId: row.source_id,
    fileId: row.file_id,
    chunkIndex: row.chunk_index,
    contentSha256: row.content_sha256.trim(),
    embeddingModel: row.embedding_model,
  }));
}

/** Сырая строка текстовой сигнатуры чата из `search_chunks` (#1269). */
export interface RawChatTextSignatureRow {
  id: string;
  source_id: string;
  chunk_index: number;
  content_sha256: string;
  embedding_model: string;
  cluster_message_ids: string[];
}

/** Маппит сырые SQL-строки текстовых сигнатур чата в типизированный список. */
export function mapChatTextSignatureRows(
  rows: readonly RawChatTextSignatureRow[],
): SearchChunkSignature[] {
  return rows.map((row) => ({
    id: row.id,
    sourceId: row.source_id,
    fileId: null,
    chunkIndex: row.chunk_index,
    contentSha256: row.content_sha256.trim(),
    embeddingModel: row.embedding_model,
    clusterMessageIds: row.cluster_message_ids ?? [],
  }));
}

/**
 * SQL чтения текстовых чанков основной ленты (`thread_root_id IS NULL`) напрямую из `search_chunks`
 * без зависимости от `search_documents` и JSONB-сканов (#1269).
 */
export function buildFindMainFeedTextSignaturesSql(
  conversationId: string,
  uniqueIds: readonly string[] | null,
): Prisma.Sql {
  const overlapFilter = uniqueIds
    ? Prisma.sql`AND (sc.source_id = ANY(${[...uniqueIds]}::uuid[]) OR sc.cluster_message_ids && ${[...uniqueIds]}::uuid[])`
    : Prisma.empty;
  return Prisma.sql`
    SELECT sc.id, sc.source_id, sc.chunk_index, sc.content_sha256, sc.embedding_model, sc.cluster_message_ids
    FROM search_chunks sc
    WHERE sc.source_type = 'message'
      AND sc.file_id IS NULL
      AND sc.conversation_id = ${conversationId}::uuid
      AND sc.thread_root_id IS NULL
      ${overlapFilter}
  `;
}

/** SQL постраничного чтения ключей текстовых чанков основной ленты (`ORDER BY id ASC LIMIT`, I7, #1269). */
export function buildFindMainFeedTextChunkKeysPageSql(
  conversationId: string,
  afterId: string | null,
  limit: number,
): Prisma.Sql {
  const cursorFilter = afterId ? Prisma.sql`AND sc.id > ${afterId}::uuid` : Prisma.empty;
  return Prisma.sql`
    SELECT sc.id, sc.source_id, sc.chunk_index
    FROM search_chunks sc
    WHERE sc.source_type = 'message'
      AND sc.file_id IS NULL
      AND sc.conversation_id = ${conversationId}::uuid
      AND sc.thread_root_id IS NULL
      ${cursorFilter}
    ORDER BY sc.id ASC
    LIMIT ${limit}
  `;
}

/** SQL чтения текстовых чанков конкретного треда беседы по partial B-tree `search_chunks_chat_scope_idx`. */
export function buildFindThreadTextSignaturesSql(
  conversationId: string,
  threadRootId: string,
): Prisma.Sql {
  return Prisma.sql`
    SELECT sc.id, sc.source_id, sc.chunk_index, sc.content_sha256, sc.embedding_model, sc.cluster_message_ids
    FROM search_chunks sc
    WHERE sc.source_type = 'message'
      AND sc.file_id IS NULL
      AND sc.conversation_id = ${conversationId}::uuid
      AND sc.thread_root_id = ${threadRootId}::uuid
  `;
}

/** SQL поиска всех `thread_root_id`, для которых в `search_chunks` есть текстовые чанки (вкл. мёртвые треды). */
export function buildFindExistingThreadRootsSql(conversationId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT DISTINCT sc.thread_root_id
    FROM search_chunks sc
    WHERE sc.source_type = 'message'
      AND sc.file_id IS NULL
      AND sc.conversation_id = ${conversationId}::uuid
      AND sc.thread_root_id IS NOT NULL
  `;
}

/** SQL синхронного удаления текстовых чанков удалённых сообщений (#1269). */
export function buildDeleteMessageTextByIdsSql(uniqueIds: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM search_chunks
    WHERE source_type = 'message'
      AND file_id IS NULL
      AND (
        source_id = ANY(${[...uniqueIds]}::uuid[])
        OR (thread_root_id = ANY(${[...uniqueIds]}::uuid[]) AND has_root_context = true)
        OR cluster_message_ids && ${[...uniqueIds]}::uuid[]
      )
  `;
}

/** SQL синхронной зачистки устаревшего текста при редактировании сообщения (`MESSAGE_EDITED`, #1269). */
export function buildDeleteEditedMessageTextByIdSql(messageId: string): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM search_chunks
    WHERE source_type = 'message'
      AND file_id IS NULL
      AND (
        source_id = ${messageId}::uuid
        OR cluster_message_ids && ARRAY[${messageId}::uuid]
        OR (thread_root_id = ${messageId}::uuid AND has_root_context = true)
      )
  `;
}

/** SQL прямого удаления чанков беседы по partial B-tree `search_chunks_chat_scope_idx` (без `OR EXISTS`). */
export function buildDeleteByConversationDirectSql(conversationId: string): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM search_chunks
    WHERE source_type = 'message'
      AND conversation_id = ${conversationId}::uuid
  `;
}

/** SQL страховочного удаления чанков беседы по `USING search_documents` (индексный join без Seq Scan). */
export function buildDeleteByConversationViaDocsSql(conversationId: string): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM search_chunks sc
    USING search_documents doc
    WHERE sc.source_type = 'message'
      AND doc.source_type = 'message'
      AND doc.conversation_id = ${conversationId}::uuid
      AND sc.source_id = doc.source_id
  `;
}
