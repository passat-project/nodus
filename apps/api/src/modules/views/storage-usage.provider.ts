import { Injectable } from '@nestjs/common';
import { LIST_VIEW_LIMITS } from '@nodus/contracts';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageCleanupCandidateBucket,
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { Prisma } from '../../generated/prisma/client.js';
import { ListExportsRepository } from './list-exports.repository.js';

interface ExportFileRow {
  fileId: string;
  id: string;
  entity: string;
}

/**
 * Контрибьютор принадлежности файлов CSV-выгрузок модуля `views` (#1238, I3/I6):
 * классифицирует файлы `list_exports` как `export` и отдаёт просроченные выгрузки
 * (старше `exportTtlDays`) в сценарий безопасной уборки.
 */
@Injectable()
export class ViewsStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'views';

  constructor(
    private readonly prisma: PrismaService,
    private readonly exportsRepo: ListExportsRepository,
  ) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const rows = await db.$queryRaw<ExportFileRow[]>(Prisma.sql`
      SELECT file_id AS "fileId", id, entity
      FROM list_exports
      WHERE file_id = ANY(${fileIds}::uuid[])
    `);
    for (const r of rows) {
      map.set(r.fileId, {
        fileId: r.fileId,
        source: 'export',
        contextId: r.id,
        contextLabel: `Выгрузка (${r.entity})`,
        locked: false,
        confidential: false,
      });
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<ExportFileRow[]>(Prisma.sql`
      SELECT file_id AS "fileId", id, entity
      FROM list_exports
      WHERE file_id IS NOT NULL
    `);
    return rows.map((r) => ({
      fileId: r.fileId,
      source: 'export' as const,
      contextId: r.id,
      contextLabel: `Выгрузка (${r.entity})`,
      locked: false,
      confidential: false,
    }));
  }

  async collectCleanupCandidates(): Promise<StorageCleanupCandidateBucket[]> {
    const horizon = new Date(Date.now() - LIST_VIEW_LIMITS.exportTtlDays * 86_400_000);
    const rows = await this.prisma.listExport.findMany({
      where: { createdAt: { lt: horizon }, fileId: { not: null } },
      select: { fileId: true },
    });
    return [
      {
        kind: 'unclaimed-and-exports',
        fileIds: rows.map((r) => r.fileId).filter((id): id is string => id !== null),
      },
    ];
  }

  async runCleanup(
    kind: 'unclaimed-and-exports' | 'stale-avatars-and-previews',
  ): Promise<{ fileIds: string[] }> {
    if (kind !== 'unclaimed-and-exports') return { fileIds: [] };
    const fileIds = await this.exportsRepo.deleteExpired(LIST_VIEW_LIMITS.exportTtlDays);
    return { fileIds };
  }
}
