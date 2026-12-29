import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Читает `projectId`, закрытость и признак мягкого удаления письма с поддержкой `tx` (#456, #2006). */
export async function loadLetterProjectIdAndClosed(
  db: Pick<TransactionClient, 'letter'> | undefined,
  letterId: string,
  tx?: TransactionClient,
): Promise<{ projectId: string | null; closed: boolean; deleted: boolean } | null> {
  const client = tx ?? db;
  if (!client) return null;
  const row = await client.letter.findUnique({
    where: { id: letterId },
    select: { projectId: true, systemState: true, deletedAt: true },
  });
  if (!row) return null;
  return {
    projectId: row.projectId,
    closed: row.deletedAt !== null || row.systemState === 'closed',
    deleted: row.deletedAt !== null,
  };
}

/**
 * Батч-чтение приватности и проекта писем под `ORDER BY id ASC FOR SHARE` внутри `tx` (#2006):
 * закрывает гонку TOCTOU с переносом/удалением письма при проверке пересылки.
 */
export async function loadLettersForwardPrivacyStates(
  letterIds: readonly string[],
  tx: TransactionClient,
): Promise<Map<string, { projectId: string | null; confidential: boolean; deleted: boolean }>> {
  const unique = [...new Set(letterIds)].sort();
  if (unique.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    { id: string; project_id: string | null; confidential: boolean; deleted_at: Date | null }[]
  >(Prisma.sql`
    SELECT id, project_id, confidential, deleted_at
    FROM letters
    WHERE id = ANY(${unique}::uuid[])
    ORDER BY id ASC
    FOR SHARE
  `);
  return new Map(
    rows.map((row) => [
      row.id,
      {
        projectId: row.project_id,
        confidential: row.confidential,
        deleted: row.deleted_at !== null,
      },
    ]),
  );
}
