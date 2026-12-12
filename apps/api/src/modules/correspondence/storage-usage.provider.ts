import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { Prisma } from '../../generated/prisma/client.js';

interface LetterFileRow {
  fileId: string;
  letterId: string;
  regNumber: string | null;
  subject: string;
  confidential: boolean;
}

function letterLabel(row: LetterFileRow): string {
  if (row.regNumber) return `Письмо ${row.regNumber}`;
  return row.subject ? row.subject.slice(0, 80) : 'Письмо';
}

/**
 * Контрибьютор принадлежности файлов модуля `correspondence` (#1238, I3/I6):
 * все вложения зарегистрированных и живых писем помечаются `locked: true`
 * (полная защита от удаления с экрана «Хранилище» по вердикту владельца В2)
 * и несут флаг `confidential` для сокрытия без права `correspondence.view_confidential`.
 */
@Injectable()
export class CorrespondenceStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'correspondence';

  constructor(private readonly prisma: PrismaService) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const rows = await db.$queryRaw<LetterFileRow[]>(Prisma.sql`
      SELECT la.file_id AS "fileId", l.id AS "letterId",
             l.reg_number AS "regNumber", l.subject, l.confidential
      FROM letter_attachments la
      INNER JOIN letters l ON l.id = la.letter_id
      WHERE la.file_id = ANY(${fileIds}::uuid[]) AND l.deleted_at IS NULL
    `);

    for (const r of rows) {
      const prev = map.get(r.fileId);
      map.set(r.fileId, {
        fileId: r.fileId,
        source: 'letter',
        contextId: r.letterId,
        contextLabel: letterLabel(r),
        locked: true,
        confidential: Boolean(prev?.confidential || r.confidential),
      });
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<LetterFileRow[]>(Prisma.sql`
      SELECT la.file_id AS "fileId", l.id AS "letterId",
             l.reg_number AS "regNumber", l.subject, l.confidential
      FROM letter_attachments la
      INNER JOIN letters l ON l.id = la.letter_id
      WHERE l.deleted_at IS NULL
    `);
    return rows.map((r) => ({
      fileId: r.fileId,
      source: 'letter' as const,
      contextId: r.letterId,
      contextLabel: letterLabel(r),
      locked: true,
      confidential: r.confidential,
    }));
  }
}
