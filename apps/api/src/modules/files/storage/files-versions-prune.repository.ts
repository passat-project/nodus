import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { FileBlobsRepository, type DeletingBlobRef } from './file-blobs.repository.js';

/** Результат транзакционного прореживания промежуточных версий ONLYOFFICE (#1504). */
export interface PruneOldVersionsResult {
  /** Осиротевшие CAS-блобы, переведённые в `state = 'deleting'`. */
  deletingBlobs: DeletingBlobRef[];
  /** Физические ключи legacy-версий/дериватов (`blob_id IS NULL`), подлежащие удалению. */
  legacyKeys: string[];
  affectedCount: number;
  /** Реальные физически освобождаемые байты на диске SILO. */
  freedBytes: number;
}

/**
 * Репозиторий сжатия промежуточных версий ONLYOFFICE (#1238, #1504):
 * лочит `file_objects` через `ORDER BY id FOR UPDATE OF fo` (тот же замок,
 * что `OfficeCallbackService.lockForSave`), выполняет батчевую очистку без N+1 (фикс N2)
 * и переводит освободившиеся CAS-блобы в `state = 'deleting'`.
 */
@Injectable()
export class FilesVersionsPruneRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blobsRepo: FileBlobsRepository,
  ) {}

  /**
   * Считает число удаляемых промежуточных версий ONLYOFFICE и реальный физически
   * освобождаемый объём (уникальные `blob_id` старых версий/дериватов, не удерживаемые
   * актуальными строками, плюс уникальные legacy-ключи без `blob_id`).
   */
  async summarizeOldVersions(): Promise<{ count: number; bytes: number }> {
    const [countRows, casRows, legacyRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ cnt: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS cnt
        FROM file_versions fv
        INNER JOIN file_objects fo ON fo.id = fv.file_object_id
        WHERE fo.deleted_at IS NULL
          AND fo.derived_from IS NULL
          AND fv.version < fo.version
      `),
      // Уникальные CAS-блобы, используемые только старыми версиями/дериватами живых корневых файлов.
      this.prisma.$queryRaw<Array<{ bytes: bigint }>>(Prisma.sql`
        WITH old_blob_ids AS (
          SELECT DISTINCT fv.blob_id AS id
          FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fv.version < fo.version
            AND fv.blob_id IS NOT NULL
          UNION
          SELECT DISTINCT fd.blob_id AS id
          FROM file_derivatives fd
          INNER JOIN file_objects fo ON fo.id = fd.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fd.version < fo.version
            AND fd.blob_id IS NOT NULL
        )
        SELECT COALESCE(SUM(fb.size), 0)::bigint AS bytes
        FROM file_blobs fb
        INNER JOIN old_blob_ids ob ON ob.id = fb.id
        WHERE fb.state = 'active'
          AND NOT EXISTS (SELECT 1 FROM file_objects fo2 WHERE fo2.blob_id = fb.id)
          AND NOT EXISTS (
            SELECT 1 FROM file_versions fv2
            INNER JOIN file_objects fo2 ON fo2.id = fv2.file_object_id
            WHERE fv2.blob_id = fb.id
              AND NOT (fo2.deleted_at IS NULL AND fo2.derived_from IS NULL AND fv2.version < fo2.version)
          )
          AND NOT EXISTS (
            SELECT 1 FROM file_derivatives fd2
            INNER JOIN file_objects fo2 ON fo2.id = fd2.file_object_id
            WHERE fd2.blob_id = fb.id
              AND NOT (fo2.deleted_at IS NULL AND fo2.derived_from IS NULL AND fd2.version < fo2.version)
          )
      `),
      // Уникальные legacy-ключи (`blob_id IS NULL`), не совпадающие с текущим `fo.key`.
      this.prisma.$queryRaw<Array<{ bytes: bigint }>>(Prisma.sql`
        WITH legacy_old AS (
          SELECT fv.key, MAX(fv.size)::bigint AS size
          FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fv.version < fo.version
            AND fv.blob_id IS NULL
            AND fv.key <> fo.key
          GROUP BY fv.key
          UNION ALL
          SELECT fd.key, MAX(fd.size)::bigint AS size
          FROM file_derivatives fd
          INNER JOIN file_objects fo ON fo.id = fd.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fd.version < fo.version
            AND fd.blob_id IS NULL
            AND fd.key IS NOT NULL
            AND fd.key <> fo.key
          GROUP BY fd.key
        ),
        dedup_legacy AS (
          SELECT key, MAX(size)::bigint AS size FROM legacy_old GROUP BY key
        )
        SELECT COALESCE(SUM(size), 0)::bigint AS bytes FROM dedup_legacy
      `),
    ]);

    return {
      count: Number(countRows[0]?.cnt ?? 0),
      bytes: Number(casRows[0]?.bytes ?? 0) + Number(legacyRows[0]?.bytes ?? 0),
    };
  }

  /**
   * Батчево удаляет промежуточные версии (`version < file_objects.version`) и их старые
   * производные под `ORDER BY id FOR UPDATE OF fo` (фикс N2), затем переводит осиротевшие
   * CAS-блобы в `state = 'deleting'` в каноническом порядке `file_objects → file_blobs`.
   */
  async pruneOldVersionsInTx(tx: TransactionClient): Promise<PruneOldVersionsResult> {
    const empty: PruneOldVersionsResult = {
      deletingBlobs: [],
      legacyKeys: [],
      affectedCount: 0,
      freedBytes: 0,
    };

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
    if (candidates.length === 0) return empty;

    const fileIds = candidates.map((c) => c.id);
    const currentKeyByFileId = new Map(candidates.map((c) => [c.id, c.key]));

    // Батчевая выборка всех старых версий и производных без N+1 цикла (фикс N2).
    const [oldVersions, oldDerivs] = await Promise.all([
      tx.$queryRaw<
        Array<{
          id: string;
          file_object_id: string;
          key: string;
          blob_id: string | null;
          size: number;
        }>
      >(Prisma.sql`
        SELECT fv.id, fv.file_object_id, fv.key, fv.blob_id, fv.size
        FROM file_versions fv
        INNER JOIN file_objects fo ON fo.id = fv.file_object_id
        WHERE fv.file_object_id = ANY(${fileIds}::uuid[])
          AND fv.version < fo.version
      `),
      tx.$queryRaw<
        Array<{
          id: string;
          file_object_id: string;
          key: string | null;
          blob_id: string | null;
          size: number;
        }>
      >(Prisma.sql`
        SELECT fd.id, fd.file_object_id, fd.key, fd.blob_id, fd.size
        FROM file_derivatives fd
        INNER JOIN file_objects fo ON fo.id = fd.file_object_id
        WHERE fd.file_object_id = ANY(${fileIds}::uuid[])
          AND fd.version < fo.version
      `),
    ]);

    const candidateBlobIds = new Set<string>();
    const legacyKeySizes = new Map<string, number>();

    for (const v of oldVersions) {
      if (v.blob_id) {
        candidateBlobIds.add(v.blob_id);
      } else if (v.key !== currentKeyByFileId.get(v.file_object_id) && !legacyKeySizes.has(v.key)) {
        legacyKeySizes.set(v.key, Number(v.size));
      }
    }
    for (const d of oldDerivs) {
      if (d.blob_id) {
        candidateBlobIds.add(d.blob_id);
      } else if (
        d.key &&
        d.key !== currentKeyByFileId.get(d.file_object_id) &&
        !legacyKeySizes.has(d.key)
      ) {
        legacyKeySizes.set(d.key, Number(d.size));
      }
    }

    if (oldVersions.length > 0) {
      await tx.fileVersion.deleteMany({
        where: { id: { in: oldVersions.map((v) => v.id) } },
      });
    }
    if (oldDerivs.length > 0) {
      await tx.fileDerivative.deleteMany({
        where: { id: { in: oldDerivs.map((d) => d.id) } },
      });
    }

    const deletingBlobs = await this.blobsRepo.markOrphanedBlobsDeletingInTx(tx, candidateBlobIds);
    let freedBytes = deletingBlobs.reduce((acc, b) => acc + b.size, 0);
    for (const legacySize of legacyKeySizes.values()) freedBytes += legacySize;

    return {
      deletingBlobs,
      legacyKeys: [...legacyKeySizes.keys()],
      affectedCount: oldVersions.length,
      freedBytes,
    };
  }
}
