import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { Prisma } from '../../generated/prisma/client.js';

interface UserAvatarRow {
  fileId: string;
  userId: string;
  displayName: string;
}

/**
 * Контрибьютор принадлежности аватаров сотрудников модуля `directory` (#1238, I3/I6).
 */
@Injectable()
export class DirectoryStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'directory';

  constructor(private readonly prisma: PrismaService) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const rows = await db.$queryRaw<UserAvatarRow[]>(Prisma.sql`
      SELECT avatar_file_id AS "fileId", id AS "userId", display_name AS "displayName"
      FROM users
      WHERE avatar_file_id = ANY(${fileIds}::uuid[])
    `);

    for (const r of rows) {
      map.set(r.fileId, {
        fileId: r.fileId,
        source: 'avatar',
        contextId: r.userId,
        contextLabel: r.displayName,
        locked: false,
        confidential: false,
      });
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<UserAvatarRow[]>(Prisma.sql`
      SELECT avatar_file_id AS "fileId", id AS "userId", display_name AS "displayName"
      FROM users
      WHERE avatar_file_id IS NOT NULL
    `);
    return rows.map((r) => ({
      fileId: r.fileId,
      source: 'avatar' as const,
      contextId: r.userId,
      contextLabel: r.displayName,
      locked: false,
      confidential: false,
    }));
  }
}
