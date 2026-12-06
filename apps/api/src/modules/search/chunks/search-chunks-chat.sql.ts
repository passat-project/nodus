import { toPgVectorLiteral } from '../../../core/ai-search/vector-math.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { SearchChunkSignature, SearchChunkUpsertItem } from './search-chunks.repository.js';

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

/** Возвращает детерминированно отсортированный список уникальных ключей `(sourceType, sourceId)`. */
function collectUniqueSourceKeys(
  items: readonly SearchChunkUpsertItem[],
): Array<{ sourceType: string; sourceId: string }> {
  const uniqueKeys = new Map<string, { sourceType: string; sourceId: string }>();
  for (const item of items) {
    const key = `${item.sourceType}:${item.sourceId}`;
    if (!uniqueKeys.has(key)) {
      uniqueKeys.set(key, { sourceType: item.sourceType, sourceId: item.sourceId });
    }
  }
  return [...uniqueKeys.values()].sort(
    (a, b) =>
      (a.sourceType < b.sourceType ? -1 : a.sourceType > b.sourceType ? 1 : 0) ||
      (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0),
  );
}

/**
 * Строит детерминированную блокировку `FOR SHARE OF d` на строках `search_documents`
 * перед записью чанков (ADR-0050, #1269): именно `FOR SHARE` (а не `FOR KEY SHARE`, который не
 * конфликтует с `FOR NO KEY UPDATE` при `UPDATE confidential = true`, PG Table 13.3) физически
 * сериализует вставку в `search_chunks` с параллельным переводом источника в `confidential = true`.
 * Фильтр `WHERE d.confidential = false` намеренно убран: возвращаем `d.confidential` для всех
 * найденных ключей, чтобы `syncSourceChunks` проверил 100% покрытие замком ДО `DELETE`/`INSERT`
 * и исключил MVCC-гонку под `READ COMMITTED` при лаге outbox или смене конфиденциальности.
 */
export function buildLockNonConfidentialDocsSql(
  upserts: readonly SearchChunkUpsertItem[],
): Prisma.Sql | null {
  const sorted = collectUniqueSourceKeys(upserts);
  if (sorted.length === 0) return null;

  const tuples = sorted.map((k) => Prisma.sql`(${k.sourceType}::text, ${k.sourceId}::uuid)`);
  return Prisma.sql`
    SELECT d.source_type, d.source_id, d.confidential, d.attachment_file_ids
    FROM search_documents d
    JOIN (VALUES ${Prisma.join(tuples)}) AS k(source_type, source_id)
      ON d.source_type = k.source_type
     AND d.source_id = k.source_id
    ORDER BY d.source_type ASC, d.source_id ASC
    FOR SHARE OF d
  `;
}

/**
 * Строит запрос диагностики статуса ключей в `search_documents` при неполном `INSERT ... WHERE EXISTS`:
 * отличает ADR-0050 (`confidential = true` / отвязанный `file_id`) от лага outbox-проекции (#1269).
 */
export function buildInspectDocsStatusSql(
  batch: readonly SearchChunkUpsertItem[],
): Prisma.Sql | null {
  const sorted = collectUniqueSourceKeys(batch);
  if (sorted.length === 0) return null;

  const tuples = sorted.map((k) => Prisma.sql`(${k.sourceType}::text, ${k.sourceId}::uuid)`);
  return Prisma.sql`
    SELECT d.source_type, d.source_id, d.confidential, d.attachment_file_ids
    FROM search_documents d
    JOIN (VALUES ${Prisma.join(tuples)}) AS k(source_type, source_id)
      ON d.source_type = k.source_type
     AND d.source_id = k.source_id
  `;
}

/**
 * Классифицирует пропущенные/заблокированные чанки на 3 несмешиваемых исхода (#1269):
 * - `confidential`: строго `d.confidential === true` (ADR-0050 — сносим источник/беседу);
 * - `staleAttachments`: `d.confidential === false`, но `item.fileId` отсутствует в `d.attachment_file_ids`
 *   (отвязанный/purged файл либо лаг outbox — откатываем запись, НЕ снося всю беседу/документ);
 * - `missing`: родителя вообще нет в `search_documents` (лаг outbox → ретрай).
 */
export function classifySkippedChunkBatch(
  slice: readonly SearchChunkUpsertItem[],
  docs: ReadonlyArray<{
    source_type: string;
    source_id: string;
    confidential: boolean;
    attachment_file_ids?: string[] | null;
  }>,
): { confidential: number; staleAttachments: number; missing: number } {
  const byKey = new Map(
    docs.map((d) => [
      `${d.source_type}:${d.source_id}`,
      { confidential: d.confidential, attachmentIds: new Set(d.attachment_file_ids ?? []) },
    ]),
  );
  let confidential = 0;
  let staleAttachments = 0;
  let missing = 0;
  for (const item of slice) {
    const status = byKey.get(`${item.sourceType}:${item.sourceId}`);
    if (status === undefined) {
      missing += 1;
    } else if (status.confidential) {
      confidential += 1;
    } else if (item.fileId !== null && !status.attachmentIds.has(item.fileId)) {
      staleAttachments += 1;
    }
  }
  return { confidential, staleAttachments, missing };
}

/**
 * Строит батчевый `INSERT ... SELECT ... WHERE EXISTS (search_documents.confidential = false) ON CONFLICT DO UPDATE`.
 * В паре с `buildLockNonConfidentialDocsSql` даёт физически атомарный DB-level замок ADR-0050 (#1269).
 */
export function buildUpsertChunksBatchSql(batch: readonly SearchChunkUpsertItem[]): Prisma.Sql {
  const rowsSql = batch.map((item) => {
    const vectorLiteral = toPgVectorLiteral(item.embedding);
    const clusterIds = item.clusterMessageIds ? [...item.clusterMessageIds] : [];
    const convId = item.conversationId ?? null;
    const threadRootId = item.threadRootId ?? null;
    const hasRootContext = Boolean(item.hasRootContext);
    return Prisma.sql`(
      ${item.sourceType}::text,
      ${item.sourceId}::uuid,
      ${item.fileId}::uuid,
      ${item.chunkIndex}::int,
      ${item.page}::int,
      ${item.headingSlug}::text,
      ${item.headingPath}::text,
      ${item.contextPrefix}::text,
      ${item.content}::text,
      ${item.contentSha256}::char(64),
      ${item.embeddingModel}::text,
      ${vectorLiteral}::halfvec,
      ${clusterIds}::uuid[],
      ${convId}::uuid,
      ${threadRootId}::uuid,
      ${hasRootContext}::boolean
    )`;
  });
  return Prisma.sql`
    INSERT INTO search_chunks (
      source_type, source_id, file_id, chunk_index, page,
      heading_slug, heading_path, context_prefix, content,
      content_sha256, embedding_model, embedding, cluster_message_ids,
      conversation_id, thread_root_id, has_root_context, updated_at
    )
    SELECT v.source_type, v.source_id, v.file_id, v.chunk_index, v.page,
           v.heading_slug, v.heading_path, v.context_prefix, v.content,
           v.content_sha256, v.embedding_model, v.embedding, v.cluster_message_ids,
           v.conversation_id, v.thread_root_id, v.has_root_context, now()
    FROM (
      VALUES ${Prisma.join(rowsSql)}
    ) AS v (
      source_type, source_id, file_id, chunk_index, page,
      heading_slug, heading_path, context_prefix, content,
      content_sha256, embedding_model, embedding, cluster_message_ids,
      conversation_id, thread_root_id, has_root_context
    )
    WHERE EXISTS (
      SELECT 1 FROM search_documents d
      WHERE d.source_type = v.source_type
        AND d.source_id = v.source_id
        AND d.confidential = false
        AND (v.file_id IS NULL OR v.file_id = ANY(d.attachment_file_ids))
    )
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
      cluster_message_ids = EXCLUDED.cluster_message_ids,
      conversation_id = EXCLUDED.conversation_id,
      thread_root_id = EXCLUDED.thread_root_id,
      has_root_context = EXCLUDED.has_root_context,
      updated_at = now()
  `;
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

/**
 * SQL синхронного удаления текстовых чанков удалённых сообщений (#1269):
 * все три ветки поддержаны индексами (`source_idx`, `thread_root_idx`, `cluster_message_ids_gin_idx`).
 * Для корня треда с живыми ответами (`#163` надгробие) сносит строго 0-й чанк с `has_root_context = true`,
 * не уничтожая живые окна `1..N` и историю > 400 ответов (для `confidential = true` беседы всегда вызывается `deleteByConversation`).
 */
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

/**
 * SQL синхронной зачистки устаревшего текста при редактировании сообщения (`MESSAGE_EDITED`, #1269):
 * удаляет чанки основной ленты (`source_id`/`cluster_message_ids`) и строго единственный 0-й чанк треда
 * с `has_root_context = true` (использует partial B-tree `search_chunks_thread_root_idx`), не затрагивая
 * остальные 1..N окон треда и не оставляя старый текст корня навсегда в тредах > 400 ответов.
 */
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
