import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { Prisma } from '../../generated/prisma/client.js';

interface ReportFileUsageRow {
  fileId: string;
  ownerScope: string;
  ownerId: string;
  title: string | null;
}

/**
 * Контрибьютор принадлежности медиа-файлов «Отчётов» и «Главной» (#1238, #1466, I3/I6):
 * сообщает реестру «Хранилища» все живые привязки из `report_files`, чтобы изображения
 * медиа-виджетов не классифицировались как непривязанные сироты (`orphan`).
 */
@Injectable()
export class ReportsStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'report';

  constructor(private readonly prisma: PrismaService) {}

  /** Must-be-fresh проверка набора `fileIds` в `report_files` (перед корзиной и переиндексацией). */
  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const rows = await db.$queryRaw<ReportFileUsageRow[]>(Prisma.sql`
      SELECT
        rf.file_id AS "fileId",
        rf.owner_scope AS "ownerScope",
        rf.owner_id AS "ownerId",
        r.title AS "title"
      FROM report_files rf
      LEFT JOIN reports r
        ON rf.owner_scope = 'report' AND r.id::text = rf.owner_id
      WHERE rf.file_id = ANY(${fileIds}::uuid[])
    `);

    for (const row of rows) {
      map.set(row.fileId, this.toUsageRecord(row));
    }
    return map;
  }

  /** Полный сбор ссылок `report_files` для пересчёта `file_usage_index`. */
  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<ReportFileUsageRow[]>(Prisma.sql`
      SELECT
        rf.file_id AS "fileId",
        rf.owner_scope AS "ownerScope",
        rf.owner_id AS "ownerId",
        r.title AS "title"
      FROM report_files rf
      LEFT JOIN reports r
        ON rf.owner_scope = 'report' AND r.id::text = rf.owner_id
    `);
    return rows.map((row) => this.toUsageRecord(row));
  }

  /** Преобразует строку `report_files` в запись принадлежности «Хранилища». */
  private toUsageRecord(row: ReportFileUsageRow): StorageFileUsageRecord {
    const isHome = row.ownerScope === 'home';
    return {
      fileId: row.fileId,
      source: 'report',
      contextId: isHome ? null : row.ownerId,
      contextLabel: isHome ? 'Главная страница' : (row.title ?? 'Отчёт'),
      locked: false,
      confidential: false,
    };
  }
}
