import { Prisma } from '../../generated/prisma/client.js';
import type { SearchSourceRow } from '../../core/ports/search-source.port.js';

/**
 * SQL-операции синхронизации таблицы связей `search_document_files` (#1833).
 * Вынесены из `search-index.repository.ts` по правилу I5 (≤ 300 строк).
 */

/**
 * Выполняет многострочный upsert пачки документов в `search_documents` с проверкой `search_tombstones`
 * и возвращает множество реально применённых ключей `type:id` для защиты `search_document_files`
 * от stale overwrite (#1709, #1833).
 */
export async function upsertSearchDocumentsBatchTx(
  tx: Prisma.TransactionClient,
  sorted: readonly SearchSourceRow[],
): Promise<Set<string>> {
  const uuidArr = (ids: readonly string[]) =>
    ids.length === 0 ? Prisma.sql`ARRAY[]::uuid[]` : Prisma.sql`${[...ids]}::uuid[]`;
  const values = sorted.map(
    (doc) => Prisma.sql`(
      ${doc.type}::text, ${doc.id}::uuid, ${doc.title}::text, ${doc.body}::text, ${doc.keywords}::text,
      ${doc.projectId}::uuid, ${doc.spaceId ?? null}::uuid, ${doc.conversationId}::uuid,
      ${doc.counterpartyId}::uuid,
      ${doc.authorId}::uuid, ${uuidArr(doc.participantIds)},
      ${uuidArr(doc.attachmentFileIds ?? [])},
      ${doc.confidential}::boolean, ${Boolean(doc.aiExcluded || doc.confidential)}::boolean,
      ${doc.registered}::boolean, ${doc.aclKind}::text,
      ${JSON.stringify(doc.payload)}::jsonb, ${doc.sourceCreatedAt}::timestamptz, ${doc.sourceUpdatedAt}::timestamptz
    )`,
  );
  const applied = await tx.$queryRaw<Array<{ source_type: string; source_id: string }>>(Prisma.sql`
    INSERT INTO search_documents (
      source_type, source_id, title, body, keywords, project_id, space_id, conversation_id,
      counterparty_id, author_id, participant_ids, attachment_file_ids, confidential, ai_excluded, registered, acl_kind,
      payload, source_created_at, source_updated_at, indexed_at
    )
    SELECT v.source_type, v.source_id, v.title, v.body, v.keywords, v.project_id, v.space_id, v.conversation_id,
           v.counterparty_id, v.author_id, v.participant_ids, v.attachment_file_ids, v.confidential, v.ai_excluded,
           v.registered, v.acl_kind, v.payload, v.source_created_at, v.source_updated_at, CURRENT_TIMESTAMP
    FROM (VALUES ${Prisma.join(values, ', ')}) AS v (
      source_type, source_id, title, body, keywords, project_id, space_id, conversation_id,
      counterparty_id, author_id, participant_ids, attachment_file_ids, confidential, ai_excluded, registered, acl_kind,
      payload, source_created_at, source_updated_at
    )
    WHERE NOT EXISTS (
      SELECT 1 FROM search_tombstones t
      WHERE t.source_type = v.source_type
        AND t.source_id = v.source_id
        AND t.deleted_at >= v.source_updated_at
    )
    ON CONFLICT (source_type, source_id) DO UPDATE SET
      title = EXCLUDED.title,
      body = EXCLUDED.body,
      keywords = EXCLUDED.keywords,
      project_id = EXCLUDED.project_id,
      space_id = EXCLUDED.space_id,
      conversation_id = EXCLUDED.conversation_id,
      counterparty_id = EXCLUDED.counterparty_id,
      author_id = EXCLUDED.author_id,
      participant_ids = EXCLUDED.participant_ids,
      attachment_file_ids = EXCLUDED.attachment_file_ids,
      confidential = EXCLUDED.confidential,
      ai_excluded = EXCLUDED.ai_excluded,
      registered = EXCLUDED.registered,
      acl_kind = EXCLUDED.acl_kind,
      payload = EXCLUDED.payload,
      source_created_at = EXCLUDED.source_created_at,
      source_updated_at = EXCLUDED.source_updated_at,
      indexed_at = CURRENT_TIMESTAMP
    WHERE EXCLUDED.source_updated_at >= search_documents.source_updated_at
    RETURNING source_type, source_id
  `);
  return new Set(applied.map((row) => `${row.source_type}:${row.source_id}`));
}

/**
 * Атомарно обновляет связи `(file_id, source_type, source_id)` в текущей транзакции `apply`
 * строго для тех родительских документов, чья версия реально применилась (`RETURNING`, защита от stale overwrite).
 */
export async function syncSearchDocumentFilesTx(
  tx: Prisma.TransactionClient,
  docs: readonly SearchSourceRow[],
  appliedKeys?: ReadonlySet<string>,
): Promise<void> {
  const docsWithLinks = docs.filter(
    (doc) =>
      doc.linkedFileIds !== undefined &&
      (appliedKeys === undefined || appliedKeys.has(`${doc.type}:${doc.id}`)),
  );
  if (docsWithLinks.length === 0) return;

  const sourcePairs = docsWithLinks.map((doc) => Prisma.sql`(${doc.type}::text, ${doc.id}::uuid)`);
  await tx.$executeRaw(Prisma.sql`
    DELETE FROM search_document_files sdf
    USING (VALUES ${Prisma.join(sourcePairs, ', ')}) AS v(source_type, source_id)
    WHERE sdf.source_type = v.source_type AND sdf.source_id = v.source_id
  `);

  const linkTuples: Prisma.Sql[] = [];
  for (const doc of docsWithLinks) {
    for (const fileId of new Set(doc.linkedFileIds ?? [])) {
      linkTuples.push(Prisma.sql`(${fileId}::uuid, ${doc.type}::text, ${doc.id}::uuid)`);
    }
  }
  if (linkTuples.length === 0) return;

  // Записываем связи только для фактически существующих (не отброшенных tombstone) строк `search_documents`.
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO search_document_files (file_id, source_type, source_id)
    SELECT v.file_id, v.source_type, v.source_id
    FROM (VALUES ${Prisma.join(linkTuples, ', ')}) AS v(file_id, source_type, source_id)
    WHERE EXISTS (
      SELECT 1 FROM search_documents d
      WHERE d.source_type = v.source_type AND d.source_id = v.source_id
    )
    ON CONFLICT (file_id, source_type, source_id) DO NOTHING
  `);
}

/**
 * Удаляет осиротевшие связи `search_document_files` после удаления родительской строки.
 * Для `type === 'file'` связи намеренно сохраняются при soft-удалении/корзине (`TRASHED`),
 * чтобы восстановление (`RESTORED`) не теряло видимость файла; очистка по `file_id` идёт только на `PURGED`.
 */
export async function cleanupDocumentFilesOnRemoveTx(
  tx: Prisma.TransactionClient,
  type: string,
  id: string,
): Promise<void> {
  if (type === 'file') return;
  await tx.$executeRaw(Prisma.sql`
    DELETE FROM search_document_files
    WHERE source_type = ${type} AND source_id = ${id}::uuid
      AND NOT EXISTS (
        SELECT 1 FROM search_documents d
        WHERE d.source_type = ${type} AND d.source_id = ${id}::uuid
      )
  `);
}

/**
 * Удаляет осиротевшие связи `search_document_files` после mark-and-sweep очистки родительского типа.
 * Для `type === 'file'` — no-op (исключает окно гонки с публикацией новых вложений при `--rebuild`).
 */
export async function cleanupDocumentFilesOnSweep(
  prisma: { $executeRaw: Prisma.TransactionClient['$executeRaw'] },
  type: string,
): Promise<void> {
  if (type === 'file') return;
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM search_document_files sdf
    WHERE sdf.source_type = ${type}
      AND NOT EXISTS (
        SELECT 1 FROM search_documents d
        WHERE d.source_type = sdf.source_type AND d.source_id = sdf.source_id
      )
  `);
}

/** Физическое удаление связей `search_document_files` при окончательном удалении файлов (`FILE_EVENTS.PURGED`). */
export async function deleteDocumentFilesByFileIdsSql(
  prisma: { $executeRaw: Prisma.TransactionClient['$executeRaw'] },
  fileIds: readonly string[],
): Promise<void> {
  const unique = [...new Set(fileIds)];
  if (unique.length === 0) return;
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM search_document_files
    WHERE file_id = ANY(${unique}::uuid[])
  `);
}

/** Возвращает уникальные `file_id`, связанные с родительскими документами указанного проекта (#1833). */
export async function findLinkedFileIdsByProjectSql(
  prisma: { $queryRaw: Prisma.TransactionClient['$queryRaw'] },
  projectId: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ file_id: string }>>(Prisma.sql`
    SELECT DISTINCT sdf.file_id
    FROM search_document_files sdf
    JOIN search_documents d
      ON d.source_type = sdf.source_type
     AND d.source_id = sdf.source_id
    WHERE d.project_id = ${projectId}::uuid
  `);
  return rows.map((row) => row.file_id);
}

/** Возвращает уникальные `file_id`, связанные с конкретным родительским документом (#1833). */
export async function findLinkedFileIdsBySourceSql(
  prisma: { $queryRaw: Prisma.TransactionClient['$queryRaw'] },
  sourceType: string,
  sourceId: string,
): Promise<string[]> {
  return findLinkedFileIdsBySourcesSql(prisma, sourceType, [sourceId]);
}

/** Возвращает уникальные `file_id`, связанные с набором родительских документов одного типа (#1833). */
export async function findLinkedFileIdsBySourcesSql(
  prisma: { $queryRaw: Prisma.TransactionClient['$queryRaw'] },
  sourceType: string,
  sourceIds: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(sourceIds)];
  if (unique.length === 0) return [];
  const rows = await prisma.$queryRaw<Array<{ file_id: string }>>(Prisma.sql`
    SELECT DISTINCT file_id
    FROM search_document_files
    WHERE source_type = ${sourceType} AND source_id = ANY(${unique}::uuid[])
  `);
  return rows.map((row) => row.file_id);
}

/** Возвращает уникальные `file_id`, связанные с сообщениями указанной беседы (#1833). */
export async function findLinkedFileIdsByConversationSql(
  prisma: { $queryRaw: Prisma.TransactionClient['$queryRaw'] },
  conversationId: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ file_id: string }>>(Prisma.sql`
    SELECT DISTINCT sdf.file_id
    FROM search_document_files sdf
    JOIN search_documents d
      ON d.source_type = sdf.source_type
     AND d.source_id = sdf.source_id
    WHERE d.source_type = 'message' AND d.conversation_id = ${conversationId}::uuid
  `);
  return rows.map((row) => row.file_id);
}

/** Возвращает уникальные `file_id`, связанные со статьями указанного пространства БЗ (#1833). */
export async function findLinkedFileIdsBySpaceSql(
  prisma: { $queryRaw: Prisma.TransactionClient['$queryRaw'] },
  spaceId: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ file_id: string }>>(Prisma.sql`
    SELECT DISTINCT sdf.file_id
    FROM search_document_files sdf
    JOIN search_documents d
      ON d.source_type = sdf.source_type
     AND d.source_id = sdf.source_id
    WHERE d.source_type = 'kb_page' AND d.space_id = ${spaceId}::uuid
  `);
  return rows.map((row) => row.file_id);
}
