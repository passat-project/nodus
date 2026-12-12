import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { Prisma } from '../../generated/prisma/client.js';

interface KbFileRow {
  fileId: string;
  pageId: string;
  title: string;
}

/**
 * Контрибьютор принадлежности файлов модуля «База знаний» (#1238, I3/I6).
 */
@Injectable()
export class KbStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'kb';

  constructor(private readonly prisma: PrismaService) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const rows = await db.$queryRaw<KbFileRow[]>(Prisma.sql`
      SELECT f.file_id AS "fileId", p.id AS "pageId", p.title
      FROM kb_page_files f
      INNER JOIN kb_pages p ON p.id = f.page_id
      WHERE f.file_id = ANY(${fileIds}::uuid[])
    `);

    for (const r of rows) {
      map.set(r.fileId, {
        fileId: r.fileId,
        source: 'kb',
        contextId: r.pageId,
        contextLabel: r.title,
        locked: false,
        confidential: false,
      });
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<KbFileRow[]>(Prisma.sql`
      SELECT f.file_id AS "fileId", p.id AS "pageId", p.title
      FROM kb_page_files f
      INNER JOIN kb_pages p ON p.id = f.page_id
    `);
    return rows.map((r) => ({
      fileId: r.fileId,
      source: 'kb' as const,
      contextId: r.pageId,
      contextLabel: r.title,
      locked: false,
      confidential: false,
    }));
  }
}
