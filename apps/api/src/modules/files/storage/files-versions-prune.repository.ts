import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';

/**
 * Репозиторий сжатия промежуточных версий ONLYOFFICE (#1238):
 * лочит `file_objects` через `ORDER BY id FOR UPDATE OF fo` (тот же замок,
 * что `OfficeCallbackService.lockForSave`) для защиты от гонки при сохранении.
 */
@Injectable()
export class FilesVersionsPruneRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Считает объём и число промежуточных (неактуальных) версий ONLYOFFICE. */
  async summarizeOldVersions(): Promise<{ count: number; bytes: number }> {
    const rows = await this.prisma.$queryRaw<Array<{ cnt: bigint; bytes: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(fv.size), 0)::bigint AS bytes
      FROM file_versions fv
      INNER JOIN file_objects fo ON fo.id = fv.file_object_id
      WHERE fo.deleted_at IS NULL
        AND fo.derived_from IS NULL
        AND fv.version < fo.version
    `);
    return {
      count: Number(rows[0]?.cnt ?? 0),
      bytes: Number(rows[0]?.bytes ?? 0),
    };
  }

  /**
   * Удаляет промежуточные версии (`version < file_objects.version`) и их старые
   * производные под `ORDER BY id FOR UPDATE OF fo`. Возвращает ключи S3 для
   * физического удаления после коммита транзакции.
   */
  async pruneOldVersionsInTx(
    tx: TransactionClient,
  ): Promise<{ keys: string[]; affectedCount: number; freedBytes: number }> {
    const candidates = await tx.$queryRaw<Array<{ id: string; version: number; key: string }>>(
      Prisma.sql`
        SELECT DISTINCT fo.id, fo.version, fo.key
        FROM file_objects fo
        INNER JOIN file_versions fv ON fv.file_object_id = fo.id
        WHERE fo.deleted_at IS NULL
          AND fo.derived_from IS NULL
          AND fv.version < fo.version
        ORDER BY fo.id
        FOR UPDATE OF fo
      `,
    );
    if (candidates.length === 0) return { keys: [], affectedCount: 0, freedBytes: 0 };

    const keys = new Set<string>();
    let affectedCount = 0;
    let freedBytes = 0;

    for (const file of candidates) {
      const oldVersions = await tx.fileVersion.findMany({
        where: { fileObjectId: file.id, version: { lt: file.version } },
        select: { id: true, key: true, size: true },
      });
      const oldDerivs = await tx.fileDerivative.findMany({
        where: { fileObjectId: file.id, version: { lt: file.version } },
        select: { id: true, key: true, size: true },
      });
      for (const v of oldVersions) {
        if (v.key !== file.key) keys.add(v.key);
        freedBytes += v.size;
        affectedCount += 1;
      }
      for (const d of oldDerivs) {
        if (d.key && d.key !== file.key) keys.add(d.key);
        freedBytes += d.size;
      }
      if (oldVersions.length > 0) {
        await tx.fileVersion.deleteMany({ where: { id: { in: oldVersions.map((v) => v.id) } } });
      }
      if (oldDerivs.length > 0) {
        await tx.fileDerivative.deleteMany({ where: { id: { in: oldDerivs.map((d) => d.id) } } });
      }
    }

    return { keys: [...keys], affectedCount, freedBytes };
  }
}
