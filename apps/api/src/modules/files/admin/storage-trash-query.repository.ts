import type {
  StorageDeleteReason,
  StorageFileCategory,
  StorageSource,
  StorageTrashQuery,
  StorageTrashRow,
} from '@nodus/contracts';

import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { STORAGE_TRASH_RETENTION_DAYS } from '../storage/files-trash.repository.js';
import { classifyFileCategory, extractFileExtension } from './storage-category.util.js';
import {
  fallbackStorageOwner,
  loadStorageOwners,
  parseSafeStorageCursor,
  trashOrderSql,
} from './storage-owners.util.js';
import { sqlUsageVisible, type StorageVisibilityScope } from './storage-privacy.util.js';

const DAY_MS = 86_400_000;

/**
 * Сгруппированная выборка единой 30-дневной корзины (#1238, #1504, #1709):
 * одна строка = один физический файл в корзине (`COALESCE(blob_id, id)`), с подсчётом
 * оставшихся активных копий (`activeCopiesCount`, fail-closed по доменам видимости).
 */
export async function listTrashQuery(
  prisma: PrismaService,
  userProfiles: UserProfileReader,
  query: StorageTrashQuery,
  scopeOrFlag: StorageVisibilityScope | boolean,
): Promise<{
  items: StorageTrashRow[];
  nextCursor: string | null;
  totalCount: number;
  totalBytes: number;
}> {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`fo.deleted_at IS NOT NULL`,
    Prisma.sql`fo.derived_from IS NULL`,
    Prisma.sql`fui.file_id IS NOT NULL`,
    sqlUsageVisible('fui', scopeOrFlag),
  ];
  if (query.reason) {
    conditions.push(Prisma.sql`fo.deleted_reason = ${query.reason}`);
  }
  if (query.q && query.q.trim().length > 0) {
    const pattern = `%${escapeLikePattern(query.q.trim())}%`;
    conditions.push(Prisma.sql`fo.name ILIKE ${pattern} ESCAPE '\\'`);
  }

  const where = Prisma.join(conditions, ' AND ');
  const orderBy = trashOrderSql(query.sort);
  const offset = parseSafeStorageCursor(query.cursor);
  const activeConfClause = Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = fo2.id AND ${sqlUsageVisible('fui_v', scopeOrFlag)})`;

  const groupedTrashCte = Prisma.sql`
    WITH grouped AS (
      SELECT
        (ARRAY_AGG(fo.id ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS id,
        (ARRAY_AGG(fo.name ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS name,
        (ARRAY_AGG(fo.mime ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS mime,
        MAX(fo.size)::int AS size,
        (ARRAY_AGG(fo.blob_id ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS "blobId",
        (ARRAY_AGG(fo.owner_id ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS "ownerId",
        ARRAY_AGG(DISTINCT fo.owner_id ORDER BY fo.owner_id) AS "ownerIds",
        MAX(fo.deleted_at) AS "deletedAt",
        (ARRAY_AGG(fo.deleted_by ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS "deletedBy",
        (ARRAY_AGG(fo.deleted_reason ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS "deletedReason",
        (ARRAY_AGG(COALESCE(fui.source, 'orphan') ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS source,
        ARRAY_AGG(DISTINCT COALESCE(fui.source, 'orphan') ORDER BY COALESCE(fui.source, 'orphan')) AS sources,
        (ARRAY_AGG(fui.category ORDER BY fo.deleted_at DESC, fo.id ASC))[1] AS category,
        CASE WHEN COUNT(*) = 1 THEN MAX(fui.context_label) ELSE NULL END AS "contextLabel",
        MAX(COALESCE(fui.total_bytes, fo.size))::bigint AS "totalBytes",
        COUNT(*)::int AS "copyCount"
      FROM file_objects fo
      LEFT JOIN file_usage_index fui ON fui.file_id = fo.id
      WHERE ${where}
      GROUP BY COALESCE(fo.blob_id::text, fo.id::text)
    )
  `;

  const [totals, rows] = await Promise.all([
    prisma.$queryRaw<Array<{ cnt: bigint; sumBytes: bigint }>>(Prisma.sql`
      ${groupedTrashCte}
      SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(g."totalBytes"), 0)::bigint AS "sumBytes"
      FROM grouped g
    `),
    prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        mime: string;
        size: number;
        ownerId: string;
        ownerIds: string[];
        deletedAt: Date;
        deletedBy: string | null;
        deletedReason: string | null;
        source: string;
        sources: string[];
        category: string | null;
        contextLabel: string | null;
        totalBytes: bigint;
        copyCount: number;
        activeCopiesCount: number;
      }>
    >(Prisma.sql`
      ${groupedTrashCte},
      page AS (
        SELECT g.*
        FROM grouped g
        ORDER BY ${orderBy}
        LIMIT ${query.limit} OFFSET ${offset}
      )
      SELECT
        p.id, p.name, p.mime, p.size, p."ownerId", p."ownerIds",
        p."deletedAt", p."deletedBy", p."deletedReason",
        p.source, p.sources, p.category, p."contextLabel",
        p."totalBytes", p."copyCount",
        CASE
          WHEN p."blobId" IS NULL THEN 0
          ELSE (
            SELECT COUNT(*)::int
            FROM file_objects fo2
            WHERE fo2.blob_id = p."blobId"
              AND fo2.deleted_at IS NULL
              AND fo2.derived_from IS NULL
              ${activeConfClause}
          )
        END AS "activeCopiesCount"
      FROM page p
    `),
  ]);

  const userIds = [
    ...rows.flatMap((r) => [r.ownerId, ...(r.ownerIds ?? [])]),
    ...rows.map((r) => r.deletedBy).filter((id): id is string => id !== null),
  ];
  const owners = await loadStorageOwners(userProfiles, userIds);
  const totalCount = Number(totals[0]?.cnt ?? 0);
  const totalBytes = Number(totals[0]?.sumBytes ?? 0);
  const nextCursor = offset + rows.length < totalCount ? String(offset + rows.length) : null;
  const nowMs = Date.now();

  const items: StorageTrashRow[] = rows.map((r) => {
    const expiresMs = r.deletedAt.getTime() + STORAGE_TRASH_RETENTION_DAYS * DAY_MS;
    const daysLeft = Math.max(0, Math.ceil((expiresMs - nowMs) / DAY_MS));
    const reason = (r.deletedReason ?? 'admin_cleanup') as StorageDeleteReason;
    const uniqueOwnerIds = r.ownerIds?.length ? r.ownerIds : [r.ownerId];
    const uniqueSources = (r.sources?.length ? r.sources : [r.source]) as StorageSource[];
    return {
      id: r.id,
      name: r.name,
      extension: extractFileExtension(r.name),
      mime: r.mime,
      category: (r.category ?? classifyFileCategory(r.name, r.mime)) as StorageFileCategory,
      size: r.size,
      totalBytes: Number(r.totalBytes ?? r.size),
      source: r.source as StorageSource,
      sources: uniqueSources,
      contextLabel: r.contextLabel,
      owner: owners.get(r.ownerId) ?? fallbackStorageOwner(r.ownerId),
      owners: uniqueOwnerIds.map((uid) => owners.get(uid) ?? fallbackStorageOwner(uid)),
      deletedAt: r.deletedAt.toISOString(),
      deletedByName: r.deletedBy ? (owners.get(r.deletedBy)?.displayName ?? null) : null,
      deletedReason: reason,
      expiresAt: new Date(expiresMs).toISOString(),
      daysLeft,
      copyCount: Math.max(1, Number(r.copyCount ?? 1)),
      activeCopiesCount: Math.max(0, Number(r.activeCopiesCount ?? 0)),
    };
  });

  return { items, nextCursor, totalCount, totalBytes };
}
