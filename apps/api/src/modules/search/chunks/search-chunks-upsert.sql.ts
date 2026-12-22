import type { SearchSourceType } from '@nodus/contracts';

import { toPgVectorLiteral } from '../../../core/ai-search/vector-math.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { SearchChunkUpsertItem } from './search-chunks.types.js';

/** Возвращает детерминированно отсортированный список уникальных ключей `(sourceType, sourceId)`,
 *  включая ВСЕ сообщения из `clusterMessageIds` чатовых эпизодов (#1709). */
function collectUniqueSourceKeys(
  items: readonly SearchChunkUpsertItem[],
): Array<{ sourceType: string; sourceId: string }> {
  const uniqueKeys = new Map<string, { sourceType: string; sourceId: string }>();
  const addKey = (sourceType: string, sourceId: string): void => {
    const key = `${sourceType}:${sourceId}`;
    if (!uniqueKeys.has(key)) uniqueKeys.set(key, { sourceType, sourceId });
  };
  for (const item of items) {
    addKey(item.sourceType, item.sourceId);
    if (item.sourceType === 'message' && item.clusterMessageIds) {
      for (const msgId of item.clusterMessageIds) addKey('message', msgId);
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
 * перед записью чанков (ADR-0050, #1269, #1709): охватывает якорь и все `clusterMessageIds`.
 */
export function buildLockNonConfidentialDocsSql(
  upserts: readonly SearchChunkUpsertItem[],
): Prisma.Sql | null {
  const sorted = collectUniqueSourceKeys(upserts);
  if (sorted.length === 0) return null;

  const tuples = sorted.map((k) => Prisma.sql`(${k.sourceType}::text, ${k.sourceId}::uuid)`);
  return Prisma.sql`
    SELECT d.source_type, d.source_id, d.confidential, d.ai_excluded, d.attachment_file_ids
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
 * отличает ADR-0050 (`confidential`/`ai_excluded`/отвязанный `file_id`) от лага проекции (#1269, #1709).
 */
export function buildInspectDocsStatusSql(
  batch: readonly SearchChunkUpsertItem[],
): Prisma.Sql | null {
  const sorted = collectUniqueSourceKeys(batch);
  if (sorted.length === 0) return null;

  const tuples = sorted.map((k) => Prisma.sql`(${k.sourceType}::text, ${k.sourceId}::uuid)`);
  return Prisma.sql`
    SELECT d.source_type, d.source_id, d.confidential, d.ai_excluded, d.attachment_file_ids
    FROM search_documents d
    JOIN (VALUES ${Prisma.join(tuples)}) AS k(source_type, source_id)
      ON d.source_type = k.source_type
     AND d.source_id = k.source_id
  `;
}

/**
 * Классифицирует пропущенные/заблокированные чанки на 3 несмешиваемых исхода (#1269, #1709):
 * - `confidential`: `d.confidential === true || d.ai_excluded === true` у якоря или любого сообщения кластера;
 * - `staleAttachments`: документ открыт, но `item.fileId` отсутствует в `d.attachment_file_ids`;
 * - `missing`: родителя или не-якорного сообщения эпизода нет в `search_documents`.
 */
export function classifySkippedChunkBatch(
  slice: readonly SearchChunkUpsertItem[],
  docs: ReadonlyArray<{
    source_type: string;
    source_id: string;
    confidential: boolean;
    ai_excluded?: boolean;
    attachment_file_ids?: string[] | null;
  }>,
): { confidential: number; staleAttachments: number; missing: number } {
  const byKey = new Map(
    docs.map((d) => [
      `${d.source_type}:${d.source_id}`,
      {
        blocked: d.confidential || Boolean(d.ai_excluded),
        attachmentIds: new Set(d.attachment_file_ids ?? []),
      },
    ]),
  );
  let confidential = 0;
  let staleAttachments = 0;
  let missing = 0;
  for (const item of slice) {
    const status = byKey.get(`${item.sourceType}:${item.sourceId}`);
    if (status === undefined) {
      missing += 1;
      continue;
    }
    if (status.blocked) {
      confidential += 1;
      continue;
    }
    if (
      item.sourceType === 'message' &&
      item.clusterMessageIds &&
      item.clusterMessageIds.length > 0
    ) {
      let clusterBlocked = false;
      let clusterMissing = false;
      for (const msgId of item.clusterMessageIds) {
        const msgStatus = byKey.get(`message:${msgId}`);
        if (msgStatus === undefined) clusterMissing = true;
        else if (msgStatus.blocked) clusterBlocked = true;
      }
      if (clusterBlocked) {
        confidential += 1;
        continue;
      }
      if (clusterMissing) {
        missing += 1;
        continue;
      }
    }
    if (item.fileId !== null && !status.attachmentIds.has(item.fileId)) {
      staleAttachments += 1;
    }
  }
  return { confidential, staleAttachments, missing };
}

/**
 * Строит батчевый `INSERT ... SELECT ... WHERE EXISTS` с DB-гардами ADR-0050 (#1269, #1709):
 * проверяет `confidential = false AND ai_excluded = false`, живые незаражённые `file_objects` + `file_text_pages`
 * и присутствие всех сообщений `cluster_message_ids` в `search_documents`.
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
        AND d.ai_excluded = false
        AND (
          v.file_id IS NULL
          OR (
            v.file_id = ANY(d.attachment_file_ids)
            AND EXISTS (
              SELECT 1
              FROM file_objects fo
              JOIN file_text_pages ftp
                ON ftp.file_id = fo.id
               AND ftp.version = fo.version
              WHERE fo.id = v.file_id
                AND fo.deleted_at IS NULL
                AND fo.scan_status <> 'infected'
                AND ftp.ocr_status = 'ready'
            )
          )
        )
        AND (
          v.source_type <> 'message'
          OR cardinality(v.cluster_message_ids) = 0
          OR (
            SELECT count(*)
            FROM search_documents cd
            WHERE cd.source_type = 'message'
              AND cd.source_id = ANY(v.cluster_message_ids)
              AND cd.confidential = false
              AND cd.ai_excluded = false
          ) = (SELECT count(DISTINCT cid) FROM unnest(v.cluster_message_ids) AS cid)
        )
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

/** Строит батчевый `DELETE FROM search_chunks` для очистки отвязанных вложений пачки источников (W11-08, #1709). */
export function buildDeleteStaleAttachmentChunksBatchSql(
  entries: readonly {
    sourceType: SearchSourceType;
    sourceId: string;
    activeFileIds: readonly string[];
  }[],
): Prisma.Sql {
  const tuples = entries.map((e) => {
    const unique = [...new Set(e.activeFileIds)];
    const keep = unique.length > 0 ? Prisma.sql`${unique}::uuid[]` : Prisma.sql`ARRAY[]::uuid[]`;
    return Prisma.sql`(${e.sourceType}::text, ${e.sourceId}::uuid, ${keep})`;
  });
  return Prisma.sql`
    DELETE FROM search_chunks sc
    USING (VALUES ${Prisma.join(tuples, ', ')}) AS v(source_type, source_id, active_file_ids)
    WHERE sc.source_type = v.source_type
      AND sc.source_id = v.source_id
      AND sc.file_id IS NOT NULL
      AND NOT (sc.file_id = ANY(v.active_file_ids))
  `;
}
