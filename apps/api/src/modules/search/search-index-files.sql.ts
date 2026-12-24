import { Prisma } from '../../generated/prisma/client.js';
import type { SearchSourceRow } from '../../core/ports/search-source.port.js';

/**
 * SQL-операции синхронизации таблицы связей `search_document_files` (#1833).
 * Вынесены из `search-index.repository.ts` по правилу I5 (≤ 300 строк).
 */

/**
 * Атомарно обновляет связи `(file_id, source_type, source_id)` в текущей транзакции `apply`
 * для всех родительских документов с заполненным `linkedFileIds`.
 */
export async function syncSearchDocumentFilesTx(
  tx: Prisma.TransactionClient,
  docs: readonly SearchSourceRow[],
): Promise<void> {
  const docsWithLinks = docs.filter((doc) => doc.linkedFileIds !== undefined);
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

/** Удаляет осиротевшие связи `search_document_files` после удаления одной строки из `search_documents`. */
export async function cleanupDocumentFilesOnRemoveTx(
  tx: Prisma.TransactionClient,
  type: string,
  id: string,
): Promise<void> {
  if (type === 'file') {
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM search_document_files
      WHERE file_id = ${id}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM search_documents d
          WHERE d.source_type = 'file' AND d.source_id = ${id}::uuid
        )
    `);
    return;
  }
  await tx.$executeRaw(Prisma.sql`
    DELETE FROM search_document_files
    WHERE source_type = ${type} AND source_id = ${id}::uuid
      AND NOT EXISTS (
        SELECT 1 FROM search_documents d
        WHERE d.source_type = ${type} AND d.source_id = ${id}::uuid
      )
  `);
}

/** Удаляет осиротевшие связи `search_document_files` после mark-and-sweep очистки типа. */
export async function cleanupDocumentFilesOnSweep(
  prisma: { $executeRaw: Prisma.TransactionClient['$executeRaw'] },
  type: string,
): Promise<void> {
  if (type === 'file') {
    await prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_document_files sdf
      WHERE NOT EXISTS (
        SELECT 1 FROM search_documents d
        WHERE d.source_type = 'file' AND d.source_id = sdf.file_id
      )
    `);
    return;
  }
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM search_document_files sdf
    WHERE sdf.source_type = ${type}
      AND NOT EXISTS (
        SELECT 1 FROM search_documents d
        WHERE d.source_type = sdf.source_type AND d.source_id = sdf.source_id
      )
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
  const rows = await prisma.$queryRaw<Array<{ file_id: string }>>(Prisma.sql`
    SELECT DISTINCT file_id
    FROM search_document_files
    WHERE source_type = ${sourceType} AND source_id = ${sourceId}::uuid
  `);
  return rows.map((row) => row.file_id);
}
