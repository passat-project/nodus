import type { StorageSiloStats } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Live-сводка логических и физических объёмов бакета SILO (#1504, ADR-0068). */
export interface LiveSiloStats {
  activeCount: number;
  activeBytes: number;
  versionsBytes: number;
  derivativesBytes: number;
  trashCount: number;
  trashBytes: number;
  physicalTotalBytes: number;
  uniqueBlobsCount: number;
  reclaimableTrashBytes: number;
}

/**
 * Считает live-агрегаты SILO напрямую по таблицам `file_objects`, `file_versions`,
 * `file_derivatives` и `file_blobs` (не опираясь на отстающий `file_usage_index`),
 * чтобы физический объём и экономия обновлялись мгновенно без пересчёта индекса.
 */
export async function readLiveSiloStats(prisma: PrismaService): Promise<LiveSiloStats> {
  const [activeAgg, trashAgg, physicalAgg, reclaimTrashAgg] = await Promise.all([
    // Логические объёмы живых корневых файлов, промежуточных версий и производных.
    prisma.$queryRaw<
      Array<{
        cnt: bigint;
        activeBytes: bigint;
        versionsBytes: bigint;
        derivativesBytes: bigint;
      }>
    >(Prisma.sql`
      SELECT
        (SELECT COUNT(*)::bigint FROM file_objects WHERE deleted_at IS NULL AND derived_from IS NULL) AS cnt,
        (SELECT COALESCE(SUM(size), 0)::bigint FROM file_objects WHERE deleted_at IS NULL AND derived_from IS NULL) AS "activeBytes",
        (
          SELECT COALESCE(SUM(fv.size), 0)::bigint
          FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fo.deleted_at IS NULL AND fo.derived_from IS NULL AND fv.version < fo.version
        ) AS "versionsBytes",
        (
          (
            SELECT COALESCE(SUM(fd.size), 0)::bigint
            FROM file_derivatives fd
            INNER JOIN file_objects fo ON fo.id = fd.file_object_id
            WHERE fo.deleted_at IS NULL AND fo.derived_from IS NULL AND fd.status = 'ready'
          ) + (
            SELECT COALESCE(SUM(ch.size), 0)::bigint
            FROM file_objects ch
            INNER JOIN file_objects p ON p.id = ch.derived_from
            WHERE p.deleted_at IS NULL AND ch.deleted_at IS NULL
          )
        )::bigint AS "derivativesBytes"
    `),
    // Логический объём корзины (удалённые корни + их промежуточные версии + производные + derived_from).
    prisma.$queryRaw<Array<{ cnt: bigint; bytes: bigint }>>(Prisma.sql`
      SELECT
        (SELECT COUNT(*)::bigint FROM file_objects WHERE deleted_at IS NOT NULL AND derived_from IS NULL) AS cnt,
        (
          (SELECT COALESCE(SUM(size), 0)::bigint FROM file_objects WHERE deleted_at IS NOT NULL AND derived_from IS NULL) +
          (
            SELECT COALESCE(SUM(fv.size), 0)::bigint
            FROM file_versions fv
            INNER JOIN file_objects fo ON fo.id = fv.file_object_id
            WHERE fo.deleted_at IS NOT NULL AND fo.derived_from IS NULL AND fv.version < fo.version
          ) +
          (
            SELECT COALESCE(SUM(fd.size), 0)::bigint
            FROM file_derivatives fd
            INNER JOIN file_objects fo ON fo.id = fd.file_object_id
            WHERE fo.deleted_at IS NOT NULL AND fo.derived_from IS NULL AND fd.status = 'ready'
          ) +
          (
            SELECT COALESCE(SUM(ch.size), 0)::bigint
            FROM file_objects ch
            INNER JOIN file_objects p ON p.id = ch.derived_from
            WHERE p.deleted_at IS NOT NULL
          )
        )::bigint AS bytes
    `),
    // Реальный физический объём SILO: активные CAS-блобы + уникальные legacy-ключи (`blob_id IS NULL`).
    prisma.$queryRaw<Array<{ blobsCount: bigint; blobsBytes: bigint; legacyBytes: bigint }>>(
      Prisma.sql`
        WITH legacy_keys AS (
          SELECT key, MAX(size)::bigint AS size FROM file_objects WHERE blob_id IS NULL GROUP BY key
          UNION ALL
          SELECT key, MAX(size)::bigint AS size FROM file_versions WHERE blob_id IS NULL GROUP BY key
          UNION ALL
          SELECT key, MAX(size)::bigint AS size FROM file_derivatives WHERE blob_id IS NULL AND key IS NOT NULL GROUP BY key
        ),
        dedup_legacy AS (
          SELECT key, MAX(size)::bigint AS size FROM legacy_keys GROUP BY key
        )
        SELECT
          (SELECT COUNT(*)::bigint FROM file_blobs WHERE state = 'active') AS "blobsCount",
          (SELECT COALESCE(SUM(size), 0)::bigint FROM file_blobs WHERE state = 'active') AS "blobsBytes",
          (SELECT COALESCE(SUM(size), 0)::bigint FROM dedup_legacy) AS "legacyBytes"
      `,
    ),
    // Реально освобождаемый объём корзины (блобы и legacy-ключи, не удерживаемые ни одним активным файлом).
    prisma.$queryRaw<Array<{ casBytes: bigint; legacyBytes: bigint }>>(Prisma.sql`
      WITH trashed_ids AS (
        SELECT id FROM file_objects WHERE deleted_at IS NOT NULL
      ),
      trash_blob_ids AS (
        SELECT DISTINCT blob_id AS id FROM file_objects WHERE id IN (SELECT id FROM trashed_ids) AND blob_id IS NOT NULL
        UNION
        SELECT DISTINCT blob_id AS id FROM file_versions WHERE file_object_id IN (SELECT id FROM trashed_ids) AND blob_id IS NOT NULL
        UNION
        SELECT DISTINCT blob_id AS id FROM file_derivatives WHERE file_object_id IN (SELECT id FROM trashed_ids) AND blob_id IS NOT NULL
      ),
      active_blob_ids AS (
        SELECT blob_id AS id FROM file_objects WHERE deleted_at IS NULL AND blob_id IS NOT NULL
        UNION
        SELECT fv.blob_id AS id FROM file_versions fv INNER JOIN file_objects fo ON fo.id = fv.file_object_id WHERE fo.deleted_at IS NULL AND fv.blob_id IS NOT NULL
        UNION
        SELECT fd.blob_id AS id FROM file_derivatives fd INNER JOIN file_objects fo ON fo.id = fd.file_object_id WHERE fo.deleted_at IS NULL AND fd.blob_id IS NOT NULL
      ),
      trash_legacy AS (
        SELECT key, MAX(size)::bigint AS size FROM file_objects WHERE id IN (SELECT id FROM trashed_ids) AND blob_id IS NULL GROUP BY key
        UNION ALL
        SELECT key, MAX(size)::bigint AS size FROM file_versions WHERE file_object_id IN (SELECT id FROM trashed_ids) AND blob_id IS NULL GROUP BY key
        UNION ALL
        SELECT key, MAX(size)::bigint AS size FROM file_derivatives WHERE file_object_id IN (SELECT id FROM trashed_ids) AND blob_id IS NULL AND key IS NOT NULL GROUP BY key
      ),
      dedup_trash_legacy AS (
        SELECT key, MAX(size)::bigint AS size FROM trash_legacy GROUP BY key
      )
      SELECT
        (
          SELECT COALESCE(SUM(fb.size), 0)::bigint
          FROM file_blobs fb
          INNER JOIN trash_blob_ids tb ON tb.id = fb.id
          WHERE fb.state = 'active'
            AND NOT EXISTS (SELECT 1 FROM active_blob_ids ab WHERE ab.id = fb.id)
        ) AS "casBytes",
        (SELECT COALESCE(SUM(size), 0)::bigint FROM dedup_trash_legacy) AS "legacyBytes"
    `),
  ]);

  return {
    activeCount: Number(activeAgg[0]?.cnt ?? 0),
    activeBytes: Number(activeAgg[0]?.activeBytes ?? 0),
    versionsBytes: Number(activeAgg[0]?.versionsBytes ?? 0),
    derivativesBytes: Number(activeAgg[0]?.derivativesBytes ?? 0),
    trashCount: Number(trashAgg[0]?.cnt ?? 0),
    trashBytes: Number(trashAgg[0]?.bytes ?? 0),
    physicalTotalBytes:
      Number(physicalAgg[0]?.blobsBytes ?? 0) + Number(physicalAgg[0]?.legacyBytes ?? 0),
    uniqueBlobsCount: Number(physicalAgg[0]?.blobsCount ?? 0),
    reclaimableTrashBytes:
      Number(reclaimTrashAgg[0]?.casBytes ?? 0) + Number(reclaimTrashAgg[0]?.legacyBytes ?? 0),
  };
}

/**
 * Считает число живых файлов из `fileIds` и реальный физический объём, который
 * освободится при их удалении (исключая CAS-блобы, удерживаемые другими файлами, C2).
 */
export async function sumReclaimableBytesByFileIdsQuery(
  prisma: PrismaService,
  fileIds: readonly string[],
): Promise<{ count: number; bytes: number }> {
  if (fileIds.length === 0) return { count: 0, bytes: 0 };
  const unique = [...new Set(fileIds)];

  const rows = await prisma.$queryRaw<
    Array<{ cnt: bigint; casBytes: bigint; legacyBytes: bigint }>
  >(Prisma.sql`
    WITH target_roots AS (
      SELECT id FROM file_objects
      WHERE id = ANY(${unique}::uuid[]) AND deleted_at IS NULL
    ),
    target_all AS (
      SELECT id FROM target_roots
      UNION
      SELECT id FROM file_objects WHERE derived_from IN (SELECT id FROM target_roots)
    ),
    target_blobs AS (
      SELECT DISTINCT blob_id AS id FROM file_objects WHERE id IN (SELECT id FROM target_all) AND blob_id IS NOT NULL
      UNION
      SELECT DISTINCT blob_id AS id FROM file_versions WHERE file_object_id IN (SELECT id FROM target_all) AND blob_id IS NOT NULL
      UNION
      SELECT DISTINCT blob_id AS id FROM file_derivatives WHERE file_object_id IN (SELECT id FROM target_all) AND blob_id IS NOT NULL
    ),
    target_legacy AS (
      SELECT key, MAX(size)::bigint AS size FROM file_objects WHERE id IN (SELECT id FROM target_all) AND blob_id IS NULL GROUP BY key
      UNION ALL
      SELECT key, MAX(size)::bigint AS size FROM file_versions WHERE file_object_id IN (SELECT id FROM target_all) AND blob_id IS NULL GROUP BY key
      UNION ALL
      SELECT key, MAX(size)::bigint AS size FROM file_derivatives WHERE file_object_id IN (SELECT id FROM target_all) AND blob_id IS NULL AND key IS NOT NULL GROUP BY key
    ),
    dedup_legacy AS (
      SELECT key, MAX(size)::bigint AS size FROM target_legacy GROUP BY key
    )
    SELECT
      (SELECT COUNT(*)::bigint FROM target_roots) AS cnt,
      (
        SELECT COALESCE(SUM(fb.size), 0)::bigint
        FROM file_blobs fb
        INNER JOIN target_blobs tb ON tb.id = fb.id
        WHERE fb.state = 'active'
          AND NOT EXISTS (
            SELECT 1 FROM file_objects fo
            WHERE fo.blob_id = fb.id AND fo.id NOT IN (SELECT id FROM target_all)
          )
          AND NOT EXISTS (
            SELECT 1 FROM file_versions fv
            WHERE fv.blob_id = fb.id AND fv.file_object_id NOT IN (SELECT id FROM target_all)
          )
          AND NOT EXISTS (
            SELECT 1 FROM file_derivatives fd
            WHERE fd.blob_id = fb.id AND fd.file_object_id NOT IN (SELECT id FROM target_all)
          )
      ) AS "casBytes",
      (SELECT COALESCE(SUM(size), 0)::bigint FROM dedup_legacy) AS "legacyBytes"
  `);

  return {
    count: Number(rows[0]?.cnt ?? 0),
    bytes: Number(rows[0]?.casBytes ?? 0) + Number(rows[0]?.legacyBytes ?? 0),
  };
}

/** Собирает секцию `silo` ответа `/overview` с расчётом логического объёма и экономии CAS (#1504). */
export function buildStorageSiloStats(
  agg: LiveSiloStats,
  oldVersionsCount: number,
  unusedBytes: number,
): StorageSiloStats {
  const logicalBytes = agg.activeBytes + agg.versionsBytes + agg.derivativesBytes + agg.trashBytes;
  const totalBytes = agg.physicalTotalBytes;
  const savedBytes = Math.max(0, logicalBytes - totalBytes);
  const savedPercent =
    logicalBytes > 0 ? Number(((savedBytes / logicalBytes) * 100).toFixed(1)) : 0;
  return {
    totalBytes,
    logicalBytes,
    savedBytes,
    savedPercent,
    uniqueBlobsCount: agg.uniqueBlobsCount,
    reclaimableTrashBytes: agg.reclaimableTrashBytes,
    activeBytes: agg.activeBytes,
    versionsBytes: agg.versionsBytes,
    derivativesBytes: agg.derivativesBytes,
    trashBytes: agg.trashBytes,
    unusedBytes,
    activeCount: agg.activeCount,
    trashCount: agg.trashCount,
    oldVersionsCount,
  };
}
