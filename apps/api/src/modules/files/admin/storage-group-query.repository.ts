import type {
  StorageFileCategory,
  StorageFileUsage,
  StorageFileUsagesResponse,
  StorageSource,
  StorageTopSavedFile,
} from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { classifyFileCategory } from './storage-category.util.js';
import { fallbackStorageOwner, loadStorageOwners } from './storage-owners.util.js';
import { sqlUsageVisible, type StorageVisibilityScope } from './storage-privacy.util.js';

const MAX_USAGES_LIST = 200;
const MAX_EXPANDED_GROUP_IDS = 1000;

/**
 * Возвращает список всех видимых активных привязок (мест использования) физического файла (#1504, #1709).
 * Скрывает недоступные домены приватности строго fail-closed в SQL.
 */
export async function listFileUsagesQuery(
  prisma: PrismaService,
  userProfiles: UserProfileReader,
  fileId: string,
  scopeOrFlag: StorageVisibilityScope | boolean,
): Promise<StorageFileUsagesResponse> {
  const confClause = Prisma.sql`AND ${sqlUsageVisible('fui', scopeOrFlag)}`;

  const targets = await prisma.$queryRaw<Array<{ id: string; blobId: string | null }>>(Prisma.sql`
    SELECT fo.id, fo.blob_id AS "blobId"
    FROM file_objects fo
    INNER JOIN file_usage_index fui ON fui.file_id = fo.id
    WHERE fo.id = ${fileId}::uuid
      AND fo.deleted_at IS NULL
      AND fo.derived_from IS NULL
      ${confClause}
    LIMIT 1
  `);

  const target = targets[0];
  if (!target) {
    throw DomainException.notFound('File not found');
  }

  const groupFilter = target.blobId
    ? Prisma.sql`fo.blob_id = ${target.blobId}::uuid`
    : Prisma.sql`fo.id = ${target.id}::uuid`;

  const [countRows, rows] = await Promise.all([
    prisma.$queryRaw<Array<{ cnt: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS cnt
      FROM file_objects fo
      INNER JOIN file_usage_index fui ON fui.file_id = fo.id
      WHERE ${groupFilter}
        AND fo.deleted_at IS NULL
        AND fo.derived_from IS NULL
        ${confClause}
    `),
    prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        source: string;
        contextLabel: string | null;
        ownerId: string;
        createdAt: Date;
        locked: boolean;
        versionCount: number;
      }>
    >(Prisma.sql`
      SELECT
        fo.id,
        fo.name,
        fui.source,
        fui.context_label AS "contextLabel",
        fui.owner_id AS "ownerId",
        fo.created_at AS "createdAt",
        fui.locked,
        fui.version_count AS "versionCount"
      FROM file_objects fo
      INNER JOIN file_usage_index fui ON fui.file_id = fo.id
      WHERE ${groupFilter}
        AND fo.deleted_at IS NULL
        AND fo.derived_from IS NULL
        ${confClause}
      ORDER BY fo.created_at ASC, fo.id ASC
      LIMIT ${MAX_USAGES_LIST}
    `),
  ]);

  const owners = await loadStorageOwners(
    userProfiles,
    rows.map((r) => r.ownerId),
  );

  const items: StorageFileUsage[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    source: r.source as StorageSource,
    contextLabel: r.contextLabel,
    owner: owners.get(r.ownerId) ?? fallbackStorageOwner(r.ownerId),
    createdAt: r.createdAt.toISOString(),
    locked: r.locked,
    versionCount: r.versionCount,
  }));

  return {
    items,
    totalCount: Number(countRows[0]?.cnt ?? items.length),
  };
}

/**
 * Расширяет переданные `fileIds` до всех видимых корневых привязок тех же физических CAS-блобов (#1504):
 * - при `onlyTrashed = false` ищет активные привязки (для «Удалить все копии в корзину»);
 * - при `onlyTrashed = true` ищет удалённые привязки в корзине (для «Восстановить» / «Удалить навсегда»);
 * - при ограниченном `scopeOrFlag` применяет fail-closed предикат `sqlUsageVisible`
 *   по доменам приватности `file_usage_index`, чтобы не затронуть скрытые файлы и не создать оракул.
 */
export async function expandGroupFileIdsQuery(
  prisma: PrismaService,
  fileIds: readonly string[],
  onlyTrashed: boolean,
  scopeOrFlag: StorageVisibilityScope | boolean,
): Promise<string[]> {
  if (fileIds.length === 0) return [];
  const unique = [...new Set(fileIds)];
  const deletedClause = onlyTrashed
    ? Prisma.sql`fo.deleted_at IS NOT NULL`
    : Prisma.sql`fo.deleted_at IS NULL`;
  const confClause = Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = fo.id AND ${sqlUsageVisible('fui_v', scopeOrFlag)})`;

  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH seed_blobs AS (
      SELECT DISTINCT fo.blob_id
      FROM file_objects fo
      WHERE fo.id = ANY(${unique}::uuid[])
        AND fo.derived_from IS NULL
        AND fo.blob_id IS NOT NULL
        AND ${deletedClause}
        ${confClause}
    )
    SELECT fo.id
    FROM file_objects fo
    WHERE fo.derived_from IS NULL
      AND ${deletedClause}
      ${confClause}
      AND (
        fo.id = ANY(${unique}::uuid[])
        OR fo.blob_id IN (SELECT blob_id FROM seed_blobs)
      )
    ORDER BY fo.id ASC
    LIMIT ${MAX_EXPANDED_GROUP_IDS}
  `);

  // Сохраняем исходные ID, чтобы мутации с недопустимыми/защищёнными ID не теряли семантику ошибок.
  return [...new Set([...unique, ...rows.map((r) => r.id)])];
}

/**
 * Возвращает топ-5 активных физических CAS-файлов с наибольшей экономией места на диске (#1504).
 * Строго fail-closed по `file_usage_index` для админа без `correspondence.view_confidential`.
 */
export async function readTopSavedFilesQuery(
  prisma: PrismaService,
  scopeOrFlag: StorageVisibilityScope | boolean,
): Promise<StorageTopSavedFile[]> {
  const confClause = Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = fo.id AND ${sqlUsageVisible('fui_v', scopeOrFlag)})`;

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      name: string;
      mime: string;
      category: string | null;
      copyCount: number;
      physicalBytes: bigint;
      savedBytes: bigint;
    }>
  >(Prisma.sql`
    SELECT
      (ARRAY_AGG(fo.id ORDER BY fo.created_at ASC, fo.id ASC))[1] AS id,
      (ARRAY_AGG(fo.name ORDER BY fo.created_at ASC, fo.id ASC))[1] AS name,
      (ARRAY_AGG(fo.mime ORDER BY fo.created_at ASC, fo.id ASC))[1] AS mime,
      (ARRAY_AGG(fui.category ORDER BY fo.created_at ASC, fo.id ASC))[1] AS category,
      COUNT(*)::int AS "copyCount",
      MAX(fo.size)::bigint AS "physicalBytes",
      ((COUNT(*) - 1) * MAX(fo.size))::bigint AS "savedBytes"
    FROM file_objects fo
    LEFT JOIN file_usage_index fui ON fui.file_id = fo.id
    WHERE fo.deleted_at IS NULL
      AND fo.derived_from IS NULL
      AND fo.blob_id IS NOT NULL
      ${confClause}
    GROUP BY fo.blob_id
    HAVING COUNT(*) > 1
    ORDER BY "savedBytes" DESC, "copyCount" DESC, id ASC
    LIMIT 5
  `);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    mime: r.mime,
    category: (r.category ?? classifyFileCategory(r.name, r.mime)) as StorageFileCategory,
    copyCount: Number(r.copyCount),
    physicalBytes: Number(r.physicalBytes),
    savedBytes: Number(r.savedBytes),
  }));
}
