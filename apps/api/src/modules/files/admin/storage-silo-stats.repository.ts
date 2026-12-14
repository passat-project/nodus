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
 * Fail-closed SQL-предикат видимости файла для админа без `correspondence.view_confidential`:
 * проверяет корень `COALESCE(alias.derived_from, alias.id)` в `file_usage_index` (дочерние
 * `body_pdf` и WebP-миниатюры наследуют гриф родителя, а неиндексированные файлы скрыты).
 */
function visibleFileClause(alias: 'fo' | 'p' | 'fo2', canViewConfidential: boolean): Prisma.Sql {
  if (canViewConfidential) return Prisma.empty;
  switch (alias) {
    case 'p':
      return Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = COALESCE(p.derived_from, p.id) AND NOT fui_v.confidential)`;
    case 'fo2':
      return Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = COALESCE(fo2.derived_from, fo2.id) AND NOT fui_v.confidential)`;
    case 'fo':
    default:
      return Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = COALESCE(fo.derived_from, fo.id) AND NOT fui_v.confidential)`;
  }
}

/**
 * Считает live-агрегаты SILO напрямую по таблицам `file_objects`, `file_versions`,
 * `file_derivatives` и `file_blobs` (2 последовательные пары запросов ≤ 2 соединения PG).
 * При `!canViewConfidential` считает метрики строго по видимому (неконфиденциальному) срезу,
 * исключая оракул существования конфиденциальных писем (#1504).
 */
export async function readLiveSiloStats(
  prisma: PrismaService,
  canViewConfidential = true,
): Promise<LiveSiloStats> {
  const visFo = visibleFileClause('fo', canViewConfidential);
  const visP = visibleFileClause('p', canViewConfidential);
  const visFo2 = visibleFileClause('fo2', canViewConfidential);

  // Этап 1: логические объёмы живых файлов и корзины (один проход по file_objects на каждый).
  const [activeAgg, trashAgg] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        cnt: bigint;
        activeBytes: bigint;
        versionsBytes: bigint;
        derivativesBytes: bigint;
      }>
    >(Prisma.sql`
      WITH live_roots AS (
        SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(fo.size), 0)::bigint AS bytes
        FROM file_objects fo
        WHERE fo.deleted_at IS NULL AND fo.derived_from IS NULL ${visFo}
      )
      SELECT
        (SELECT cnt FROM live_roots) AS cnt,
        (SELECT bytes FROM live_roots) AS "activeBytes",
        (
          SELECT COALESCE(SUM(fv.size), 0)::bigint
          FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fo.deleted_at IS NULL AND fo.derived_from IS NULL AND fv.version < fo.version ${visFo}
        ) AS "versionsBytes",
        (
          (
            SELECT COALESCE(SUM(fd.size), 0)::bigint
            FROM file_derivatives fd
            INNER JOIN file_objects fo ON fo.id = fd.file_object_id
            WHERE fo.deleted_at IS NULL AND fo.derived_from IS NULL AND fd.status = 'ready' ${visFo}
          ) + (
            SELECT COALESCE(SUM(ch.size), 0)::bigint
            FROM file_objects ch
            INNER JOIN file_objects p ON p.id = ch.derived_from
            WHERE p.deleted_at IS NULL AND ch.deleted_at IS NULL ${visP}
          )
        )::bigint AS "derivativesBytes"
    `),
    prisma.$queryRaw<Array<{ cnt: bigint; bytes: bigint }>>(Prisma.sql`
      WITH trashed_roots AS (
        SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(fo.size), 0)::bigint AS bytes
        FROM file_objects fo
        WHERE fo.deleted_at IS NOT NULL AND fo.derived_from IS NULL ${visFo}
      )
      SELECT
        (SELECT cnt FROM trashed_roots) AS cnt,
        (
          (SELECT bytes FROM trashed_roots) +
          (
            SELECT COALESCE(SUM(fv.size), 0)::bigint
            FROM file_versions fv
            INNER JOIN file_objects fo ON fo.id = fv.file_object_id
            WHERE fo.deleted_at IS NOT NULL AND fo.derived_from IS NULL AND fv.version < fo.version ${visFo}
          ) +
          (
            SELECT COALESCE(SUM(fd.size), 0)::bigint
            FROM file_derivatives fd
            INNER JOIN file_objects fo ON fo.id = fd.file_object_id
            WHERE fo.deleted_at IS NOT NULL AND fo.derived_from IS NULL AND fd.status = 'ready' ${visFo}
          ) +
          (
            SELECT COALESCE(SUM(ch.size), 0)::bigint
            FROM file_objects ch
            INNER JOIN file_objects p ON p.id = ch.derived_from
            WHERE p.deleted_at IS NOT NULL ${visP}
          )
        )::bigint AS bytes
    `),
  ]);

  // Фильтр видимых активных CAS-блобов для админа без `correspondence.view_confidential`.
  const visibleBlobFilter = canViewConfidential
    ? Prisma.empty
    : Prisma.sql`AND (
        EXISTS (SELECT 1 FROM file_objects fo2 WHERE fo2.blob_id = fb.id ${visFo2})
        OR EXISTS (
          SELECT 1 FROM file_versions fv2
          INNER JOIN file_objects fo2 ON fo2.id = fv2.file_object_id
          WHERE fv2.blob_id = fb.id ${visFo2}
        )
        OR EXISTS (
          SELECT 1 FROM file_derivatives fd2
          INNER JOIN file_objects fo2 ON fo2.id = fd2.file_object_id
          WHERE fd2.blob_id = fb.id ${visFo2}
        )
      )`;

  // Этап 2: физический объём SILO и реально освобождаемый объём корзины (индексные NOT EXISTS).
  const [physicalAgg, reclaimTrashAgg] = await Promise.all([
    prisma.$queryRaw<Array<{ blobsCount: bigint; blobsBytes: bigint; legacyBytes: bigint }>>(
      Prisma.sql`
        WITH visible_blobs AS (
          SELECT fb.size FROM file_blobs fb WHERE fb.state = 'active' ${visibleBlobFilter}
        ),
        legacy_keys AS (
          SELECT fo.key, MAX(fo.size)::bigint AS size FROM file_objects fo WHERE fo.blob_id IS NULL ${visFo} GROUP BY fo.key
          UNION ALL
          SELECT fv.key, MAX(fv.size)::bigint AS size FROM file_versions fv INNER JOIN file_objects fo ON fo.id = fv.file_object_id WHERE fv.blob_id IS NULL ${visFo} GROUP BY fv.key
          UNION ALL
          SELECT fd.key, MAX(fd.size)::bigint AS size FROM file_derivatives fd INNER JOIN file_objects fo ON fo.id = fd.file_object_id WHERE fd.blob_id IS NULL AND fd.key IS NOT NULL ${visFo} GROUP BY fd.key
        ),
        dedup_legacy AS (
          SELECT key, MAX(size)::bigint AS size FROM legacy_keys GROUP BY key
        )
        SELECT
          (SELECT COUNT(*)::bigint FROM visible_blobs) AS "blobsCount",
          (SELECT COALESCE(SUM(size), 0)::bigint FROM visible_blobs) AS "blobsBytes",
          (SELECT COALESCE(SUM(size), 0)::bigint FROM dedup_legacy) AS "legacyBytes"
      `,
    ),
    prisma.$queryRaw<Array<{ casBytes: bigint; legacyBytes: bigint }>>(Prisma.sql`
      WITH trashed_ids AS (
        SELECT fo.id FROM file_objects fo WHERE fo.deleted_at IS NOT NULL ${visFo}
      ),
      trash_blob_ids AS (
        SELECT DISTINCT blob_id AS id FROM file_objects WHERE id IN (SELECT id FROM trashed_ids) AND blob_id IS NOT NULL
        UNION
        SELECT DISTINCT blob_id AS id FROM file_versions WHERE file_object_id IN (SELECT id FROM trashed_ids) AND blob_id IS NOT NULL
        UNION
        SELECT DISTINCT blob_id AS id FROM file_derivatives WHERE file_object_id IN (SELECT id FROM trashed_ids) AND blob_id IS NOT NULL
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
            AND NOT EXISTS (SELECT 1 FROM file_objects fo2 WHERE fo2.blob_id = fb.id AND fo2.deleted_at IS NULL ${visFo2})
            AND NOT EXISTS (
              SELECT 1 FROM file_versions fv2
              INNER JOIN file_objects fo2 ON fo2.id = fv2.file_object_id
              WHERE fv2.blob_id = fb.id AND fo2.deleted_at IS NULL ${visFo2}
            )
            AND NOT EXISTS (
              SELECT 1 FROM file_derivatives fd2
              INNER JOIN file_objects fo2 ON fo2.id = fd2.file_object_id
              WHERE fd2.blob_id = fb.id AND fo2.deleted_at IS NULL ${visFo2}
            )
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
 * Считает число живых файлов из `fileIds` и реальный физический объём, который освободится
 * при их удалении (при `!canViewConfidential` — относительно видимых ссылок, без оракула).
 */
export async function sumReclaimableBytesByFileIdsQuery(
  prisma: PrismaService,
  fileIds: readonly string[],
  canViewConfidential = true,
): Promise<{ count: number; bytes: number }> {
  if (fileIds.length === 0) return { count: 0, bytes: 0 };
  const unique = [...new Set(fileIds)];
  const visFo = visibleFileClause('fo', canViewConfidential);

  const rows = await prisma.$queryRaw<
    Array<{ cnt: bigint; casBytes: bigint; legacyBytes: bigint }>
  >(Prisma.sql`
    WITH target_roots AS (
      SELECT fo.id FROM file_objects fo
      WHERE fo.id = ANY(${unique}::uuid[]) AND fo.deleted_at IS NULL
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
            WHERE fo.blob_id = fb.id AND fo.id NOT IN (SELECT id FROM target_all) ${visFo}
          )
          AND NOT EXISTS (
            SELECT 1 FROM file_versions fv
            INNER JOIN file_objects fo ON fo.id = fv.file_object_id
            WHERE fv.blob_id = fb.id AND fv.file_object_id NOT IN (SELECT id FROM target_all) ${visFo}
          )
          AND NOT EXISTS (
            SELECT 1 FROM file_derivatives fd
            INNER JOIN file_objects fo ON fo.id = fd.file_object_id
            WHERE fd.blob_id = fb.id AND fd.file_object_id NOT IN (SELECT id FROM target_all) ${visFo}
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
